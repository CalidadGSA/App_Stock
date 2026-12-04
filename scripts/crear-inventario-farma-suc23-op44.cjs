/**
 * Inventario diario FARMA forzado — sucursal 23, operador 44.
 * Uso: node --import tsx scripts/crear-inventario-farma-suc23-op44.cjs
 */
require('../src/load-env');

const { insertRows, queryOne, withTransaction } = require('../src/lib/db/app-db-cjs.cjs');

const SUCURSAL_ID = 23;
const OPERADOR_ID = 44;
const CATEGORIA = 'FARMA';
const TRIMESTRE = 'Q32026';

const PRODUCTO_IDS = [
  1000100405,
  1001300009,
  1019300067,
  1012500125,
  1012500139,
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
  const descripcion = `FARMA forzado — ${ids.length} productos`;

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
