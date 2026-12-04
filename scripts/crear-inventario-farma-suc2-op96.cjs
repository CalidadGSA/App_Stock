/**
 * Inventario diario FARMA forzado — sucursal 2, operador 96.
 * Uso: node --import tsx scripts/crear-inventario-farma-suc2-op96.cjs
 */
require('../src/load-env');

const { insertRows, queryOne, withTransaction } = require('../src/lib/db/app-db-cjs.cjs');

const SUCURSAL_ID = 2;
const OPERADOR_ID = 96;
const CATEGORIA = 'FARMA';
const TRIMESTRE = 'Q32026';

const PRODUCTO_IDS = [
  3003733916, 3003733920, 3003733915, 3003733918, 3003733919, 3003733917,
  3003734066, 3003734067, 3003734068, 3003734069, 2049800054, 2049800055,
  1049800260, 1049800265, 1049800256, 2090600025, 3003720260, 3003729837,
  3003717754, 3003718783, 3003716515, 3003716514, 3003716549, 3003716551,
  2019300010, 2019300011, 3003722605, 3003722607, 3003701232, 3003722608,
  3003718565, 3003702045, 3003703556, 3003733908, 2046600066, 3003718558,
  3003705847, 3003705846, 3003732214, 3003733987, 3003733934, 3003716060,
  3003715784, 3003715786, 3003715785, 3003733879, 1080600054, 1066500120,
  3003733979, 3003733976, 2090300001, 2090300002, 3003733795, 3003733794,
  3003734141, 3003734139, 3003734140, 3003734142, 3003734143, 3003734144,
  3003734145, 3003734146,
];

async function main() {
  const { getFichasInventarioDiario } = await import('../src/lib/padron-productos-lookup.ts');

  const op = await queryOne('select idoperador from operadores where idoperador = $1 limit 1', [
    OPERADOR_ID,
  ]);
  if (!op) {
    console.error('Operador no encontrado:', OPERADOR_ID);
    process.exit(1);
  }

  const suc = await queryOne(
    'select sucursal, nombrefantasia, activa from sucursales where sucursal = $1 limit 1',
    [SUCURSAL_ID]
  );
  if (!suc?.activa) {
    console.error('Sucursal no disponible:', SUCURSAL_ID);
    process.exit(1);
  }

  const ids = Array.from(new Set(PRODUCTO_IDS));
  const descripcion = `FARMA forzados Q32026 — excluidos/remanentes (${ids.length} productos)`;

  console.log(
    JSON.stringify({
      sucursal: suc.nombrefantasia,
      operador: OPERADOR_ID,
      total: ids.length,
    })
  );

  // Con `sinPadron` ya completa desde onze_center.medicamentos lo que el padrón no tiene.
  const fichas = await getFichasInventarioDiario(ids, {
    sinPadron: true,
    drogueria: false,
    trimestre: TRIMESTRE,
  });

  let resultado;
  try {
    resultado = await withTransaction(async (db) => {
      const [control] = await insertRows(
        'controles_inventario',
        [
          {
            sucursal_id: SUCURSAL_ID,
            usuario_id: OPERADOR_ID,
            origen: 'Sucursal',
            tipo: 'diario',
            categoria_macro: CATEGORIA,
            descripcion,
            estado: 'en_progreso',
          },
        ],
        { returning: 'id', db }
      );

      const filas = fichas.map((f) => ({
        control_id: control.id,
        producto_id_sistema: f.producto_id_sistema,
        codigo_barras: f.codigo_barras,
        descripcion: f.descripcion || `Producto ${f.producto_id_sistema}`,
        presentacion: f.presentacion,
        laboratorio: f.laboratorio,
        sector: null,
        modulo: null,
        fila: null,
        posicion: null,
        stock_sistema: 0,
        stock_sist_cajas: null,
        stock_sist_unidades: null,
        stock_real_cajas: null,
        stock_real_unidades: null,
        stock_real: 0,
      }));
      await insertRows('controles_inventario_detalle', filas, { db });

      const conteo = await queryOne(
        'select count(*)::int as n from controles_inventario_detalle where control_id = $1',
        [control.id],
        db
      );
      return { controlId: control.id, cargados: conteo?.n ?? filas.length };
    });
  } catch (e) {
    console.error('Fallo; no se creó el control', e.message || e);
    process.exit(1);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        control_id: resultado.controlId,
        sucursal_id: SUCURSAL_ID,
        sucursal: suc.nombrefantasia,
        usuario_id: OPERADOR_ID,
        solicitados: ids.length,
        cargados: resultado.cargados,
        url_path: `/inventario/${resultado.controlId}`,
        descripcion,
      },
      null,
      2
    )
  );
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
