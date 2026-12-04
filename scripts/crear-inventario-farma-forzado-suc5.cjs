/**
 * Crea un inventario diario FARMA en sucursal 5 con IDs fijos (excluidos del cupo
 * por filtro padrón), asignado a operador 140.
 *
 * Uso: node --import tsx scripts/crear-inventario-farma-forzado-suc5.cjs
 */
require('../src/load-env');

const { insertRows, queryOne, withTransaction } = require('../src/lib/db/app-db-cjs.cjs');

const SUCURSAL_ID = 5;
const OPERADOR_ID = 140;
const CATEGORIA = 'FARMA';
const TRIMESTRE = 'Q32026';

/** Lista aportada por el usuario (74 productos). */
const PRODUCTO_IDS = [
  3003733840, 3003733842, 3003733841, 3003733835, 3003733836, 3003733837,
  3003733838, 3003733839, 3003733965, 3003733964, 3003733962, 3003733966,
  3003733963, 3003733972, 3003733969, 3003733970, 3003733968, 3003733973,
  3003733974, 3003733971, 3003733967, 3003733827, 3003733797, 3003733798,
  3003733799, 3003733801, 3003733811, 3003733802, 3003733803, 3003733804,
  3003733805, 3003733916, 3003733920, 3003733915, 3003733918, 3003733919,
  3003733917, 3003733806, 3003733807, 3003733812, 3003733810, 3003733954,
  3003733813, 3003733953, 3003733952, 3003733950, 3003733951, 3003733825,
  2087100012, 2071900083, 2071900089, 2071900111, 3003716985, 3003718258,
  3003718558, 3003705847, 3003705846, 3003733930, 3003733942, 3003733935,
  3003733872, 3003733934, 3003733879, 1080600054, 3003733979, 3003733980,
  2090300002, 3003723951, 3003733938, 3003733992, 3003733795, 3003733794,
  3003733940, 3003733829,
];

async function main() {
  const { getFichasInventarioDiario } = await import('../src/lib/padron-productos-lookup.ts');

  const op = await queryOne('select idoperador from operadores where idoperador = $1 limit 1', [
    OPERADOR_ID,
  ]);
  if (!op) {
    console.error('Operador 140 no encontrado');
    process.exit(1);
  }

  const suc = await queryOne(
    'select sucursal, nombrefantasia, activa from sucursales where sucursal = $1 limit 1',
    [SUCURSAL_ID]
  );
  if (!suc || !suc.activa) {
    console.error('Sucursal 5 no disponible');
    process.exit(1);
  }

  const ids = Array.from(new Set(PRODUCTO_IDS));
  console.log(
    `Creando inventario diario ${CATEGORIA} sucursal ${SUCURSAL_ID} (${suc.nombrefantasia}) — ${ids.length} productos — operador ${OPERADOR_ID}`
  );

  const descripcion = `FARMA forzados Q32026 — excluidos por padrón (${ids.length} productos)`;

  // Con `sinPadron` ya completa desde onze_center.medicamentos lo que el padrón no tiene.
  const fichas = await getFichasInventarioDiario(ids, {
    sinPadron: true,
    drogueria: false,
    trimestre: TRIMESTRE,
  });

  const { controlId, count, filas } = await withTransaction(async (db) => {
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
    console.log('Control creado:', control.id);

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
    return { controlId: control.id, count: conteo?.n, filas };
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        control_id: controlId,
        sucursal_id: SUCURSAL_ID,
        sucursal: suc.nombrefantasia,
        usuario_id: OPERADOR_ID,
        tipo: 'diario',
        categoria_macro: CATEGORIA,
        solicitados: ids.length,
        cargados: count ?? filas.length,
        url_path: `/inventario/${controlId}`,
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
