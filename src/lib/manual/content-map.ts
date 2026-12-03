import type { ManualPageDef } from '@/lib/manual/types';

/** Contenido por ítem del menú lateral (id en app-nav). */
export const MANUAL_NAV_CONTENT: Record<string, ManualPageDef> = {
  dashboard: {
    id: 'dashboard',
    label: 'Dashboard',
    eyebrow: 'Panel principal',
    title: 'Dashboard',
    blocks: [
      {
        type: 'paragraph',
        text: 'El dashboard es el punto de entrada después del login. Resume el estado de la sucursal con indicadores y accesos rápidos.',
      },
      {
        type: 'list',
        items: [
          'Controles de inventario en progreso y pendientes de revisión.',
          'Productos por vencer y alertas de vencimientos.',
          'Progreso del trimestre de inventario, expandible por macro categoría.',
          'Accesos directos a las secciones más usadas.',
        ],
      },
      {
        type: 'callout',
        title: 'Modo mantenimiento',
        text: 'Si la base de datos de Plex está desactualizada, la app puede entrar en mantenimiento. Los operadores de sucursal no podrán iniciar inventarios diarios hasta que finalice la sincronización.',
        variant: 'warning',
      },
    ],
  },
  kpis: {
    id: 'kpis',
    label: 'KPIs mensuales',
    eyebrow: 'Panel principal',
    title: 'KPIs mensuales',
    blocks: [
      {
        type: 'paragraph',
        text: 'Dos indicadores del mes para la sucursal activa, visibles para todos los usuarios. Elegí el mes arriba a la derecha; los administradores además pueden elegir otra sucursal.',
      },
      {
        type: 'steps',
        steps: [
          {
            title: 'Diferencias de inventario vs stock valorizado',
            text: 'Suma en pesos (a costo) de las diferencias en cajas de todos los controles cerrados en el mes, de cualquier origen: sobrante (positivo), faltante (negativo) y neto, con detalle por tipo de control. Se compara con el stock valorizado de la sucursal (onze_center a costo de lista). Para meses ya cerrados se usa el último valor guardado de ese mes; si dice «aprox.» es porque no había registro y se usa el stock de hoy.',
          },
          {
            title: 'Bajas y altas de stock vs facturación',
            text: 'Operaciones de stock de Onze agrupadas por motivo (Vencido, Devolución, Roto, Ajustes, etc.), con signo: las altas suman y las bajas restan. Cada baja cuenta en el mes en que se cargó la operación, igual que en el informe mensual. Se muestran a costo (si la línea no trae costo, se calcula como precio × 0,65) y a precio de venta. Se comparan con la facturación neta del mes: FV/TF/TK menos las notas de crédito que anulan esas ventas.',
          },
        ],
      },
      {
        type: 'callout',
        title: 'Si aparece «Onze no disponible»',
        text: 'Las bajas, la facturación y el stock valorizado se leen en vivo de onze_center. Si la base no responde, el KPI de diferencias se muestra igual y el resto queda marcado como no disponible; volvé a intentar más tarde.',
        variant: 'info',
      },
    ],
  },
  estado: {
    id: 'estado',
    label: 'Estado',
    eyebrow: 'Panel principal',
    title: 'Estado de la sucursal',
    blocks: [
      {
        type: 'paragraph',
        text: 'Lo que la sucursal tiene pendiente hoy, en una sola pantalla. Cada sección muestra la cantidad y se despliega para ver el detalle.',
      },
      {
        type: 'list',
        items: [
          'Envíos interfarmacia sin recibir: lo que otra sucursal envió y todavía no se confirmó como recibido.',
          'Pendientes de entrega: vales generados por la sucursal que todavía no se entregaron.',
          'Facturas sin cargar en el ERP: facturas de droguería con 2 días o más que todavía no se cargaron.',
          'Facturas cargadas con diferencia: facturas cargadas con cantidades distintas a las de la droguería.',
          'Quiebres: productos con mínimo que están en 0 según el pedido diario de Abastecimiento, con las unidades sugeridas y el costo estimado. Se puede buscar y filtrar por macro categoría (según la categoría de stock del padrón, la misma regla que inventarios) y por clase ABC, e imprimir en PDF lo que se está mostrando.',
        ],
      },
      {
        type: 'callout',
        title: 'Descartar una factura cargada con diferencia',
        text: 'Si la factura está bien cargada aunque tenga diferencia (por ejemplo, la droguería mandó un reemplazo), usá «Descartar» e indicá el motivo, que es obligatorio. Deja de contar en esta pantalla y se puede restaurar después.',
        variant: 'tip',
        permission: 'estado.descartar_cargadas_diferencia',
      },
      {
        type: 'callout',
        title: 'Otras sucursales',
        text: 'Arriba podés elegir otra sucursal. Además se ven los resúmenes de todas las sucursales: facturas atrasadas por cargar y quiebres por sucursal (comparados con el pedido más completo de cada una en los últimos 7 días).',
        variant: 'info',
        soloAdmin: true,
      },
    ],
  },
  'stock-psicotropicos': {
    id: 'stock-psicotropicos',
    label: 'Psicotrópicos en stock',
    eyebrow: 'Panel principal',
    title: 'Psicotrópicos en stock',
    blocks: [
      {
        type: 'paragraph',
        text: 'Listado de los psicotrópicos con existencia en la sucursal, con su laboratorio y stock actual.',
      },
      {
        type: 'list',
        items: [
          'Buscá por producto, laboratorio o código.',
          'Descargá el listado en PDF para imprimirlo: lleva la sucursal, la fecha y el operador en el encabezado.',
        ],
      },
    ],
  },
  'inventario-nuevo': {
    id: 'inventario-nuevo',
    label: 'Inventario diario',
    eyebrow: 'Inventario',
    title: 'Inventario diario',
    blocks: [
      {
        type: 'paragraph',
        text: 'El inventario diario trabaja con una lista precargada de productos según la categoría macro elegida (FARMA, BIENESTAR o PSICOTROPICOS). No se pueden agregar líneas nuevas: solo se cuentan los productos asignados.',
      },
      {
        type: 'steps',
        steps: [
          {
            title: 'Crear el control',
            text: 'En «Inventario diario», elegí la categoría macro y confirmá. Se generan automáticamente todas las líneas del padrón para esa macro categoría.',
          },
          {
            title: 'Escanear o seleccionar',
            text: 'Usá el lector de código de barras o hacé clic en un producto de la tabla.',
          },
          {
            title: 'Cargar stock real',
            text: 'Ingresá cajas y unidades contadas. Enter o «Confirmar» guarda la línea. Los productos ya inventariados pasan al final de la lista.',
          },
          {
            title: 'Revisar y cerrar',
            text: 'Usá «Revisar diferencias» para verificar faltantes/sobrantes. Al cerrar el control queda registrado para el progreso trimestral.',
          },
        ],
      },
      {
        type: 'callout',
        title: 'Lupa de imágenes',
        text: 'En la ficha del producto, el ícono de lupa abre Google Imágenes con código de barras, nombre y presentación para identificar el producto.',
        variant: 'tip',
      },
    ],
  },
  'inventario-ocasional': {
    id: 'inventario-ocasional',
    label: 'Inventario ocasional',
    eyebrow: 'Inventario',
    title: 'Inventario ocasional',
    blocks: [
      {
        type: 'paragraph',
        text: 'Permite contar productos libremente, sin lista precargada. Útil para revisiones puntuales o productos fuera del inventario diario.',
      },
      {
        type: 'steps',
        steps: [
          { title: 'Iniciar', text: 'Creá un control ocasional desde el menú correspondiente.' },
          {
            title: 'Agregar productos',
            text: 'Escaneá códigos de barras o buscá por nombre/troquel en el padrón. Cada producto se agrega como línea nueva.',
          },
          {
            title: 'Contar y cerrar',
            text: 'Completá el stock real de cada línea y cerrá el control cuando termines.',
          },
        ],
      },
    ],
  },
  'inventario-stock-negativo': {
    id: 'inventario-stock-negativo',
    label: 'Inventario stock negativo',
    eyebrow: 'Inventario',
    title: 'Inventario stock negativo',
    blocks: [
      {
        type: 'paragraph',
        text: 'Abre un inventario con los productos de la sucursal que tienen stock negativo en el sistema, para contarlos y corregirlos.',
      },
      {
        type: 'steps',
        steps: [
          {
            title: 'Elegir la categoría',
            text: 'Elegí la categoría macro. Cada opción muestra cuántos productos tienen stock negativo; si no hay ninguno, no se puede elegir.',
          },
          {
            title: 'Abrir el inventario',
            text: 'Se traen hasta 50 productos, del más negativo al menos negativo. Podés agregar una descripción opcional (por ejemplo, «góndola 3»).',
          },
          {
            title: 'Contar y cerrar',
            text: 'El stock de sistema se consulta al abrir cada producto. Se cuenta y se cierra como cualquier inventario.',
          },
        ],
      },
      {
        type: 'callout',
        title: 'Productos que ya se contaron',
        text: 'Los productos que ya están en otro inventario abierto o que se contaron y esperan el ajuste no se vuelven a traer: aparecen como «esperan ajuste».',
        variant: 'info',
      },
    ],
  },
  'inventario-auditoria': {
    id: 'inventario-auditoria',
    label: 'Auditoría de stock',
    eyebrow: 'Inventario',
    title: 'Auditoría de stock',
    blocks: [
      {
        type: 'paragraph',
        text: 'Los controles de auditoría los realiza el equipo de administración en sucursales. El escaneo es libre y el stock de sistema se consulta al momento del conteo.',
      },
      {
        type: 'list',
        items: [
          'Al cerrar, las líneas quedan en estado auditado.',
          'Las diferencias se revisan en «Diferencias de auditoría».',
          'No está disponible para operadores de sucursal en el menú habitual.',
        ],
      },
    ],
  },
  'inventario-auditoria-sorpresa': {
    id: 'inventario-auditoria-sorpresa',
    label: 'Auditoría integral',
    eyebrow: 'Inventario',
    title: 'Auditoría integral',
    blocks: [
      {
        type: 'paragraph',
        text: 'Carga masiva de productos desde un archivo CSV. Genera un inventario con lista precargada similar al diario, pero con el definido por el archivo de auditoría.',
      },
      {
        type: 'steps',
        steps: [
          { title: 'Subir CSV', text: 'Seleccioná el archivo con los productos a auditar.' },
          { title: 'Contar', text: 'Los productos pendientes quedan arriba; los ya contados, abajo.' },
          { title: 'Cerrar', text: 'Revisá diferencias antes de dar por finalizada la auditoría.' },
        ],
      },
    ],
  },
  'generar-informe': {
    id: 'generar-informe',
    label: 'Generar informe',
    eyebrow: 'Inventario',
    title: 'Informe de auditoría',
    blocks: [
      {
        type: 'paragraph',
        text: 'Arma el informe de auditoría de stock y cumplimiento de procedimientos de la sucursal en la que estás. El puntaje arranca en 100 y se actualiza mientras completás.',
      },
      {
        type: 'steps',
        steps: [
          {
            title: 'Datos generales',
            text: 'Fecha, auditor/a y responsable presente en la sucursal. La sucursal es la de la sesión.',
          },
          {
            title: 'Resultado del conteo y pendientes',
            text: 'Cargá bien contados, mal recontados, mal facturados y los de origen no detectado (los productos auditados son la suma; todos menos los bien contados cuentan como diferencia). Cargá también los pendientes de entrega por antigüedad y los envíos interfarmacia sin recepcionar: debajo se muestran los de hoy según Onze y «Usar estos datos» los completa.',
          },
          {
            title: 'Atraso del inventario diario',
            text: 'Se calcula solo: avance real contra el esperado hasta ayer.',
          },
          {
            title: 'Checklist de procedimientos',
            text: 'Marcá «Cumple» o «No cumple» en cada procedimiento, con un comentario si hace falta. Cada «No cumple» resta 5 puntos.',
          },
          {
            title: 'Anotaciones finales',
            text: 'Observaciones, compromisos o acciones correctivas acordadas, responsable de las acciones y fecha de seguimiento.',
          },
          {
            title: 'Generar',
            text: '«Generar PDF» descarga el informe.',
          },
        ],
      },
      {
        type: 'callout',
        title: 'SharePoint y correo',
        text: 'Si está configurado, al generar el informe también se sube a SharePoint, en la carpeta del año y del mes auditado, y se envía por correo a la sucursal con el PDF adjunto. Debajo del botón se ve a qué correo va y en qué carpeta queda. Si algo falla, «Reintentar» lo vuelve a enviar sin generar el informe de nuevo. Si lo regenerás el mismo día, el archivo de SharePoint se reemplaza y la sucursal recibe otro correo.',
        variant: 'info',
      },
      {
        type: 'callout',
        title: 'Auditoría de un mes anterior',
        text: 'Si auditás un mes a principios del siguiente (por ejemplo, noviembre en los primeros días de diciembre), elegí ese mes en «Carpeta del mes auditado». Hasta el día 10 se sugiere solo el mes anterior cuando la sucursal todavía no tiene informe de ese mes.',
        variant: 'tip',
      },
      {
        type: 'callout',
        title: 'Lo cargado no se pierde',
        text: 'Lo que vas completando queda guardado en el navegador hasta que generes otro informe o cambie el día. «Empezar un informe nuevo» lo borra.',
        variant: 'info',
      },
    ],
  },
  'inventario-laboratorio': {
    id: 'inventario-laboratorio',
    label: 'Inventario por laboratorio',
    eyebrow: 'Inventario',
    title: 'Inventario por laboratorio',
    blocks: [
      {
        type: 'paragraph',
        text: 'Abre un inventario con todos los productos activos de Farma de un laboratorio, en orden alfabético, en la sucursal en la que estás.',
      },
      {
        type: 'steps',
        steps: [
          { title: 'Elegir el laboratorio', text: 'Buscalo por nombre (por ejemplo, «BAGO») y seleccionalo.' },
          {
            title: 'Abrir el inventario',
            text: 'Podés agregar una descripción opcional, por ejemplo el motivo del control.',
          },
          {
            title: 'Contar y cerrar',
            text: 'El stock de sistema se consulta al abrir cada producto. Se cuenta y se cierra como cualquier inventario.',
          },
        ],
      },
      {
        type: 'callout',
        title: 'Lo hace auditoría',
        text: 'Es un control de auditoría: sus diferencias no vuelven a aparecer en la auditoría de stock.',
        variant: 'info',
      },
    ],
  },
  'inventario-diferencias-auditoria': {
    id: 'inventario-diferencias-auditoria',
    label: 'Dif. auditoría',
    eyebrow: 'Inventario',
    title: 'Diferencias de auditoría',
    blocks: [
      {
        type: 'paragraph',
        text: 'Listado consolidado de diferencias detectadas en controles de auditoría. Permite filtrar por sucursal, período y estado del control.',
      },
    ],
  },
  'inventario-lista': {
    id: 'inventario-lista',
    label: 'Controles',
    eyebrow: 'Inventario',
    title: 'Controles de inventario',
    blocks: [
      {
        type: 'paragraph',
        text: 'Historial de todos los controles de la sucursal. Desde aquí podés reabrir un control en progreso o consultar uno cerrado.',
      },
      {
        type: 'list',
        items: [
          'Estado: en progreso, cerrado, etc.',
          'Tipo: diario, ocasional, auditoría.',
          'Acceso al detalle con el listado de productos contados.',
          'Se puede filtrar por fecha, tipo y estado del control.',
        ],
      },
    ],
  },
  'inventario-diferencias': {
    id: 'inventario-diferencias',
    label: 'Diferencias',
    eyebrow: 'Inventario',
    title: 'Resumen de diferencias',
    blocks: [
      {
        type: 'paragraph',
        text: 'Muestra productos con diferencia entre stock de sistema y stock contado en inventarios de la sucursal. Sirve para priorizar ajustes y seguimiento.',
      },
      {
        type: 'list',
        items: [
          'Se puede filtrar por fecha, operador y tipo de inventario de origen.',
          'Se pueden exportar las diferencias en un PDF.',
        ],
      },
      {
        type: 'callout',
        title: 'Corregir un conteo',
        text: 'Con «Editar» en la línea se cambia el stock real contado. Se puede mientras la línea no esté ajustada; para corregir una que no dio diferencia, elegí «Todas (contadas)» en los filtros. Las líneas sin diferencia quedan bloqueadas (marca «Período ajustado») cuando ya se exportó el ajuste del período.',
        variant: 'info',
      },
      {
        type: 'callout',
        title: 'Excluir diferencias de los KPIs',
        text: 'Tildá las diferencias que no son responsabilidad de la sucursal y usá la barra de exclusión: dejan de contar en los KPIs y las métricas, pero siguen en el listado.',
        variant: 'tip',
        permission: 'inventario.excluir_diferencias',
      },
    ],
  },
  'inventario-diferencias-consolidado': {
    id: 'inventario-diferencias-consolidado',
    label: 'Consolidado',
    eyebrow: 'Inventario',
    title: 'Diferencias consolidado',
    blocks: [
      {
        type: 'paragraph',
        text: 'Vista multi-sucursal de diferencias de inventario. Solo para perfiles con acceso administrativo.',
      },
      {
        type: 'list',
        items: [
          'Se puede filtrar por fecha, periodo, macro categoría y tipo de inventario de origen.',
          'Se pueden exportar las diferencias en un PDF.',
        ],
      },
    ],
  },
  'vencimientos-nuevo': {
    id: 'vencimientos-nuevo',
    label: 'Nuevo control',
    eyebrow: 'Vencimientos',
    title: 'Control de vencimientos',
    blocks: [
      {
        type: 'paragraph',
        text: 'Iniciá un control escaneando los productos con fecha de vencimiento en góndola o depósito. Cada lectura registra cantidad y vencimiento.',
      },
      {
        type: 'steps',
        steps: [
          { title: 'Crear control', text: 'Desde «Control de vencimientos» iniciá un nuevo control.' },
          { title: 'Escanear', text: 'Leé el código de barras e ingresá cantidad y fecha de vencimiento.' },
          { title: 'Cerrar', text: 'Al finalizar, cerrá el control para que los datos se reflejen en los listados.' },
        ],
      },
    ],
  },
  'vencimientos-lista': {
    id: 'vencimientos-lista',
    label: 'Controles venc.',
    eyebrow: 'Vencimientos',
    title: 'Controles de vencimientos',
    blocks: [
      {
        type: 'paragraph',
        text: 'Historial de controles de vencimientos realizados.',
      },
      {
        type: 'list',
        items: [
          'Podés consultar detalles o continuar un control abierto.',
          'Podés filtrar por fecha y estado del control.',
        ],
      },
      {
        type: 'callout',
        title: 'Eliminar un control',
        text: 'Un control cargado por error se puede borrar con todos sus productos. No se puede deshacer.',
        variant: 'warning',
        permission: 'vencimientos.eliminar',
      },
    ],
  },
  'vencimientos-por-vencer': {
    id: 'vencimientos-por-vencer',
    label: 'Por vencer',
    eyebrow: 'Vencimientos',
    title: 'Productos por vencer',
    blocks: [
      {
        type: 'paragraph',
        text: 'Listado de líneas cargadas en controles que están próximas a vencer. Podés usar múltiples filtros y ordenar por columnas.',
      },
      {
        type: 'callout',
        title: 'Marcar vendido (manual)',
        text: 'Usá «Vendido» para descontar unidades vendidas de una línea e «Arreglar vendido» si te equivocaste. Cuando lo vendido alcanza lo cargado, la línea queda liquidada. El botón «Quitar» sirve solo para corregir un error de carga (no es una venta).',
        variant: 'info',
      },
    ],
  },
  'vencimientos-consolidado': {
    id: 'vencimientos-consolidado',
    label: 'Consolidado',
    eyebrow: 'Vencimientos',
    title: 'Por vencer consolidado',
    blocks: [
      {
        type: 'paragraph',
        text: 'Listado de productos por vencer en todas las sucursales. Útil para planificación centralizada.',
      },
      {
        type: 'list',
        items: [
          'Se puede filtrar por sucursal, periodo, categoría',
          'Se pueden exportar los productos por vencer en un PDF.',
          'Se puede ordenar por columnas.',
        ],
      },
    ],
  },
  'vencimientos-para-devolver': {
    id: 'vencimientos-para-devolver',
    label: 'Para devolver',
    eyebrow: 'Vencimientos',
    title: 'Productos para devolver',
    blocks: [
      {
        type: 'paragraph',
        text: 'Productos que cumplen criterios de devolución a droguería según proximidad al vencimiento (según la categoría de stock del padrón: BIENESTAR 10 días antes de vencer; FARMA y PSICOTRÓPICOS 40 días antes).',
      },
      {
        type: 'steps',
        steps: [
          { title: 'Revisar listado', text: 'Filtrá por bulto/droguería si corresponde. Las ventas posteriores a la carga ya están descontadas al entrar.' },
          {
            title: 'Devolver',
            text: 'Usá «Devolver todos» por sucursal. Si se vendió menos del 50 % de la carga original, la observación es obligatoria.',
          },
        ],
      },
    ],
  },
  'vencimientos-devoluciones': {
    id: 'vencimientos-devoluciones',
    label: 'Devoluciones',
    eyebrow: 'Vencimientos',
    title: 'Historial de devoluciones',
    blocks: [
      {
        type: 'paragraph',
        text: 'Registro de devoluciones realizadas. Permite auditar qué se devolvió, cuándo y con qué observaciones.',
      },
    ],
  },
  'vencimientos-descuentos': {
    id: 'vencimientos-descuentos',
    label: 'Descuentos',
    eyebrow: 'Vencimientos',
    title: 'Descuentos por vencimiento',
    blocks: [
      {
        type: 'paragraph',
        text: 'Configuración de reglas de descuento según días al vencimiento y categoría. Incluye asignación de productos específicos cuando aplica.',
      },
    ],
  },
  'resumen-trimestral': {
    id: 'resumen-trimestral',
    label: 'Resumen trimestral',
    eyebrow: 'Administración',
    title: 'Resumen trimestral',
    blocks: [
      {
        type: 'paragraph',
        text: 'Seguimiento del cumplimiento de inventarios diarios por trimestre y sucursal, con desglose por macro categoría y estado de cierre.',
      },
    ],
  },
  'vueltas-psicos': {
    id: 'vueltas-psicos',
    label: 'Vueltas psicotrópicos',
    eyebrow: 'Administración',
    title: 'Vueltas de psicotrópicos',
    blocks: [
      {
        type: 'paragraph',
        text: 'Cuántas veces por trimestre cada sucursal tiene que inventariar los psicotrópicos (entre 1 y 20; si no se configura, 4). Se usa al generar la base del trimestre y para calcular el avance esperado.',
      },
      {
        type: 'list',
        items: [
          'Cambiá el número de la sucursal y guardá esa fila, o usá «Guardar cambios» para guardar todas las modificadas.',
          'La flecha circular deshace el cambio de una fila antes de guardarlo.',
        ],
      },
    ],
  },
  'correos-sucursales': {
    id: 'correos-sucursales',
    label: 'Correos de sucursales',
    eyebrow: 'Administración',
    title: 'Correos de sucursales',
    blocks: [
      {
        type: 'paragraph',
        text: 'A qué correo se envían los informes de cada sucursal (por ejemplo, el informe de auditoría).',
      },
      {
        type: 'list',
        items: [
          'Si dejás el campo vacío se usa el correo del ERP; la marca «en uso» indica cuál se está usando.',
          'Podés poner varios correos separados por coma.',
          'Arriba se avisa cuántas sucursales no tienen ningún correo: a esas no se les puede enviar el informe.',
          'Enter o «Guardar» guarda la fila.',
        ],
      },
      {
        type: 'callout',
        title: 'Por qué no se edita el correo del ERP',
        text: 'La sincronización con el ERP reescribe ese correo. El que cargás acá es propio de la app y no se pisa.',
        variant: 'info',
      },
    ],
  },
  'informe-mensual': {
    id: 'informe-mensual',
    label: 'Informe mensual',
    eyebrow: 'Administración',
    title: 'Informe mensual',
    blocks: [
      {
        type: 'paragraph',
        text: 'Métricas mensuales por sucursal: vencidos cargados y vendidos, costos, productos inventariados y diferencias en cajas.',
      },
    ],
  },
  'diferencias-psico-ocasional': {
    id: 'diferencias-psico-ocasional',
    label: 'Dif. psico',
    eyebrow: 'Administración',
    title: 'Diferencias psico / estupefacientes',
    blocks: [
      {
        type: 'paragraph',
        text: 'Reporte focalizado en controlados y estupefacientes con diferencias en inventarios ocasionales o auditorías.',
      },
    ],
  },
  ajustes: {
    id: 'ajustes',
    label: 'Ajustes',
    eyebrow: 'Administración',
    title: 'Ajustes de stock',
    blocks: [
      {
        type: 'paragraph',
        text: 'Exportá diferencias de inventario para aplicar ajustes en el sistema. Podés filtrar por repetidos (mismas diferencias en varios controles).',
      },
      {
        type: 'list',
        items: ['Revisá cada línea antes de exportar.'],
      },
      {
        type: 'paragraph',
        text: 'Cada exportación queda registrada en «Historial de ajustes», desde donde se puede volver a descargar.',
        permission: 'admin.ajustes_historial',
      },
    ],
  },
  'ajustes-historial': {
    id: 'ajustes-historial',
    label: 'Historial ajustes',
    eyebrow: 'Administración',
    title: 'Historial de ajustes',
    blocks: [
      {
        type: 'paragraph',
        text: 'Consulta de exportaciones y ajustes realizados anteriormente, con fecha, operador y alcance.',
      },
    ],
  },
  'roles-permisos': {
    id: 'roles-permisos',
    label: 'Roles',
    eyebrow: 'Administración',
    title: 'Roles y permisos',
    blocks: [
      {
        type: 'paragraph',
        text: 'Administrá roles personalizados y asigná permisos a operadores. Cada permiso habilita ítems del menú y APIs asociadas.',
      },
      {
        type: 'list',
        items: [
          'Operador sucursal: inventario y vencimientos de su sucursal.',
          'Admin: reportes, ajustes, auditorías, sin modo mantenimiento ni inventario diario forzado en todos los casos.',
          'Superadmin: acceso total incl. mantenimiento y sincronización.',
        ],
      },
    ],
  },
  'padron-productos': {
    id: 'padron-productos',
    label: 'Padrón',
    eyebrow: 'Administración',
    title: 'Padrón de productos',
    blocks: [
      {
        type: 'paragraph',
        text: 'Mantenimiento del padrón final: códigos, descripciones, macro, fraccionable y datos de búsqueda.',
      },
      {
        type: 'list',
        items: [
          'Se pueden seleccionar columnas especificas o todas.',
          'Se puede exportar el padron completo o segun las columnas seleccionadas en un archivo Excel.',
          'Se puede buscar un productopor código de barras, troquel o descripción.',
          'Los productos se dan de alta solo en el ERP (Plex): desde la app se editan, no se crean.',
        ],
      },
      {
        type: 'callout',
        title: 'De dónde sale el PVP',
        text: 'Los montos a PVP salen de las listas de precios de Plex (PrecioAlfabeta). En los resúmenes de diferencias (sucursal, auditoría y consolidado) cada diferencia se valoriza con el PVP del día del control, así el monto no cambia con los aumentos posteriores. En «Por vencer» se usa el PVP de hoy, porque es mercadería que todavía se vende. Si un producto no tiene precio en Plex, su monto queda vacío y no suma al total. Los KPIs, el tablero y los informes no usan el PVP: valorizan a costo.',
        variant: 'info',
      },
      {
        type: 'callout',
        title: 'Fraccionados',
        text: 'Los montos de diferencias tienen en cuenta las unidades sueltas: se convierten a fracción de caja según las unidades por envase del producto. Por ejemplo, una diferencia de 10 comprimidos de una caja de 30 vale un tercio de la caja, no una caja entera ni cero.',
        variant: 'info',
      },
      {
        type: 'callout',
        title: 'Activar un producto dado de baja en el ERP',
        text: 'La columna «activo» la sincroniza Plex y no se puede editar. Para usar en esta app un producto que el ERP dio de baja, poné «activomanual» en S: la app lo considera vigente si activo = S o activomanual = S (escaneo, buscadores, inventarios y vencimientos). Para desactivarlo de nuevo, volvé a dejarlo en N. Se puede hacer de a uno o con la edición masiva.',
        variant: 'tip',
      },
      {
        type: 'callout',
        title: 'Campos bloqueados',
        text: 'Los campos que vienen de Plex (plexdr) u Onze Center aparecen con candado y no se pueden editar: el sync del padrón los sobrescribe. Solo se editan los campos propios de GSA (categoria, cat_macro, temporada, formato, sub_categoria, comisiones_vc, cronica, etc.).',
        variant: 'info',
      },
      {
        type: 'steps',
        steps: [
          {
            title: 'Edición masiva: elegir los productos',
            text: 'Tildá productos con el casillero de cada fila (la selección se mantiene al cambiar de página) o hacé una búsqueda y usá «todos los resultados», que incluye las páginas que no estás viendo.',
          },
          {
            title: 'Elegir columnas y valores',
            text: 'Abrí «Edición masiva», seleccioná una o varias columnas editables y escribí el nuevo valor de cada una. «Dejar vacío» borra el contenido de esa columna.',
          },
          {
            title: 'Confirmar',
            text: 'Antes de aplicar se muestra cuántos productos se van a modificar y con qué valores. El cambio se aplica a todas las coincidencias de la búsqueda, aunque sean miles, y no se puede deshacer: revisá bien el número antes de confirmar.',
          },
        ],
      },
    ],
  },
};

MANUAL_NAV_CONTENT['tablero-sucursales'] = {
  id: 'tablero-sucursales',
  label: 'Tablero sucursales',
  eyebrow: 'Administración',
  title: 'Tablero de sucursales',
  blocks: [
    {
      type: 'paragraph',
      text: 'Resumen del mes elegido de todas las sucursales en una tabla. Arriba se ve el trimestre, el día hábil y el avance esperado a la fecha. Si elegís un mes pasado, avance y stock total salen de las fotos de cierre (igual que en KPIs); si falta alguna foto, se avisa y se muestra el dato de hoy como aproximado.',
    },
    {
      type: 'list',
      items: [
        'Avance y desvío: productos inventariados sobre la base del trimestre, y la diferencia en puntos con el esperado (negativo = atrasada).',
        'Faltantes: a costo, de los controles cerrados del mes, y su porcentaje sobre el stock controlado (en gris, sobre el stock total del mes).',
        'Bajas: pérdidas efectivas a PVP (vencidos, roturas, uso interno, egreso de mercadería) y su porcentaje sobre la facturación neta. Las devoluciones recuperables no cuentan.',
        'Vales generados en el mes.',
      ],
    },
    {
      type: 'callout',
      title: 'Ordenar y profundizar',
      text: 'Hacé clic en el encabezado de una columna para ordenar. El nombre de la sucursal abre sus KPIs mensuales de ese mes.',
      variant: 'tip',
      permission: 'kpis.mensuales',
    },
  ],
};

MANUAL_NAV_CONTENT.incidencias = {
  id: 'incidencias',
  label: 'Incidencias',
  eyebrow: 'Administración',
  title: 'Incidencias',
  blocks: [
    {
      type: 'paragraph',
      text: 'Ranking de los productos que más veces aparecieron con diferencia en controles cerrados, para detectar los que se repiten.',
    },
    {
      type: 'list',
      items: [
        'Filtrá por sucursal (o todas), rango de fechas y cuántos mostrar (top 10 a 500).',
        'Por producto se ve cuántas veces tuvo diferencia, faltantes, sobrantes, la diferencia acumulada, el monto y la fecha de la última.',
        'Al abrir un producto se ve su historial de diferencias, control por control.',
      ],
    },
  ],
};

MANUAL_NAV_CONTENT['base-productos'] = {
  id: 'base-productos',
  label: 'Generar bases',
  eyebrow: 'Administración',
  title: 'Generar bases de inventario',
  blocks: [
    {
      type: 'paragraph',
      text: 'Genera la base de productos que cada sucursal tiene que inventariar en el trimestre, que es la que usan el inventario diario y el avance.',
    },
    {
      type: 'steps',
      steps: [
        { title: 'Elegir el trimestre', text: 'Año y trimestre (Q1 a Q4).' },
        {
          title: 'Elegir las sucursales',
          text: 'Tildá las sucursales o usá «Todas» / «Ninguna».',
        },
        {
          title: 'Generar',
          text: 'Tarda entre 3 y 5 minutos y sigue corriendo aunque cierres la pantalla. Al terminar muestra cuántos productos entraron y cuántos quedaron afuera (hospitalarios y por precio mínimo).',
        },
      ],
    },
    {
      type: 'callout',
      title: 'Si ya hay una base cargada',
      text: 'La pantalla avisa. Generar de nuevo la borra y la reemplaza, incluido el avance de lo ya inventariado. Si la generación falla antes de escribir, no se toca nada.',
      variant: 'warning',
    },
    {
      type: 'callout',
      title: 'Reclasificar por categoría de stock',
      text: 'Si cambiaste la categoría de stock de algunos productos en el padrón, «Reclasificar» los mueve en la base del trimestre actual (por ejemplo, de Bienestar a Farma) sin perder lo ya inventariado. Tarda uno o dos minutos.',
      variant: 'tip',
    },
  ],
};

/** Opciones de la sección Sistema del menú lateral: `permiso` o 'superadmin', como en el menú. */
export const MANUAL_SISTEMA_PAGES: { permiso: string; page: ManualPageDef }[] = [
  {
    permiso: 'superadmin',
    page: {
      id: 'sistema',
      label: 'Mantenimiento',
      eyebrow: 'Sistema',
      title: 'Modo mantenimiento',
      blocks: [
        {
          type: 'paragraph',
          text: 'Desde la sección Sistema del menú lateral podés activar el modo mantenimiento. Mientras esté activo, los operadores de sucursal no pueden hacer inventarios diarios, ocasionales, por laboratorio ni de stock negativo.',
        },
      ],
    },
  },
  {
    permiso: 'sesiones.revocar',
    page: {
      id: 'sesiones',
      label: 'Sesiones',
      eyebrow: 'Sistema',
      title: 'Cerrar sesión en otros dispositivos',
      blocks: [
        {
          type: 'paragraph',
          text: 'En la sección Sistema del menú lateral, «Cerrar sesión en otros dispositivos» cierra tu sesión en todos los demás equipos y deja abierta solo la actual. Usalo si te olvidaste la sesión abierta en otra computadora.',
        },
      ],
    },
  },
  {
    permiso: 'sistema.diccionario_datos',
    page: {
      id: 'diccionario-datos',
      label: 'Diccionario de datos',
      eyebrow: 'Sistema',
      title: 'Diccionario de datos',
      blocks: [
        {
          type: 'paragraph',
          text: 'Explica de dónde sale cada indicador de los informes y KPIs: su definición, las tablas que usa y la consulta. Sirve para entender o validar un número antes de compararlo con otra fuente.',
        },
      ],
    },
  },
];

export const MANUAL_STATIC_PAGES: Record<string, Omit<ManualPageDef, 'id'> & { id: string }> = {
  portada: {
    id: 'portada',
    label: 'Portada',
    eyebrow: '',
    title: 'Manual de usuario',
    isCover: true,
    blocks: [],
  },
  introduccion: {
    id: 'introduccion',
    label: 'Introducción',
    eyebrow: 'Comenzar',
    title: '¿Qué es Gestión Stock?',
    blocks: [
      {
        type: 'paragraph',
        text: 'Gestión Stock es la aplicación web para controlar inventarios de sucursal, auditorías de stock y vencimientos de productos farmacéuticos. Se integra con el padrón de productos de Plex y el stock de cada sucursal.',
      },
    ],
  },
  acceso: {
    id: 'acceso',
    label: 'Acceso',
    eyebrow: 'Comenzar',
    title: 'Ingreso a sucursal',
    blocks: [
      {
        type: 'steps',
        steps: [
          {
            title: 'Usuario y código',
            text: 'Ingresá tu nombre de operador y código personal en la pantalla de login.',
          },
          {
            title: 'Sucursal',
            text: 'Seleccioná la sucursal.',
          },
          {
            title: 'Contraseña de sucursal',
            text: 'Ingresá la contraseña de sucursal adicional.',
          },
          {
            title: 'Sesión',
            text: 'Si la sesión expira, volverás al login. Los datos guardados en controles no se pierden.',
          },
        ],
      },
      {
        type: 'callout',
        title: 'Administradores',
        text: 'Los perfiles admin y superadmin pueden operar sin sucursal fija o cambiar de sucursal según la función que estén ejecutando.',
        variant: 'info',
        soloAdmin: true,
      },
    ],
  },
  navegacion: {
    id: 'navegacion',
    label: 'Navegación',
    eyebrow: 'Comenzar',
    title: 'Menú y pantallas',
    blocks: [
      {
        type: 'paragraph',
        text: 'El menú lateral agrupa las funciones por área: General, Inventario, Vencimientos y Administración. Solo verás las opciones habilitadas para tu rol.',
      },
      {
        type: 'list',
        items: [
          'En móvil, abrí el menú con el ícono de tres rayas.',
          'Durante un inventario o control de vencimientos activo, el menú se oculta para maximizar el espacio.',
          'El interruptor de tema claro/oscuro está en la barra superior.',
        ],
      },
    ],
  },
  faq: {
    id: 'faq',
    label: 'FAQ',
    eyebrow: 'Ayuda',
    title: 'Preguntas frecuentes',
    blocks: [
      {
        type: 'faq',
        items: [
          {
            q: '¿Por qué no puedo iniciar un inventario diario?',
            a: 'Puede estar activo el modo mantenimiento mientras se sincroniza la base de datos de Plex.',
            permission: 'inventario.diario',
          },
          {
            q: '¿El producto no aparece al escanear en inventario diario?',
            a: 'Solo están habilitados los productos de la macro del control. Verificá que el código corresponda a un ítem de la lista.',
            permission: 'inventario.diario',
          },
          {
            q: '¿Cuándo es obligatoria la observación en devoluciones?',
            a: 'Cuando se vendió menos del 50 % de la cantidad original cargada en el control de vencimientos.',
            permission: 'vencimientos.vencidos',
          },
          {
            q: '¿Por qué no veo una opción que usa un compañero?',
            a: 'El menú y este manual muestran solo lo que tu rol tiene habilitado. Si necesitás otra pantalla, pedíselo a un administrador.',
          },
        ],
      },
    ],
  },
};

export const ROL_LABELS: Record<string, string> = {
  operador_sucursal: 'Operador de sucursal',
  admin: 'Administrador',
  superadmin: 'Superadministrador',
};
