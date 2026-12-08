// Guía "Tipo de Incidente -> Módulo(s) de BAC-EX" para la pantalla de Soporte. Catálogo de tipos
// confirmado por Marilyn/Kleimer; los que no tienen módulo asignado (opciones: []) se muestran
// en la pantalla como "sin módulo asignado" en vez de ocultarse, para que la lista sea completa.
// Cada entrada tiene un array "tipos" (en vez de un solo string) porque varios tipos reales de
// incidente pueden condensarse en una sola fila cuando todos resuelven al mismo módulo (ej.
// "Crear O Actualizar Cliente" / "Crear Materiales Proveedor" / "Crear proveedores"); y un array
// "opciones" porque, al revés, un solo tipo puede resolverse desde más de un módulo (ej.
// "Creación de Documentos"), y es el usuario quien decide cuál corresponde según el caso.
// "__admin__" es el mismo ADMIN_KEY usado en App.jsx para el área de Administración. Label/icono
// se repiten aquí en vez de importarse de areas/index.js para no crear un ciclo de imports
// (areas/index.js -> soporte/index.js -> Incidentes.jsx -> este archivo -> areas/index.js).
//
// OJO: este mismo catálogo (tipos + opciones) existe también en server/incidenteModulos.js, para
// que el webhook de tickets pueda sugerir el módulo con solo el asunto del correo, sin depender
// del navegador. Mantener ambos archivos sincronizados a mano -- no se comparte un import porque
// client/ y server/ son dos proyectos Node independientes.
export const INCIDENTE_MODULOS = [
  {
    tipos: ["Creación de Documentos"],
    opciones: [
      { areaKey: "cfo", moduloKey: "docProvisionalNic", moduloLabel: "Crear Documento Provisional", moduloIcon: "📄" },
      { areaKey: "cfo", moduloKey: "crearDocumentosPostFacturacion", moduloLabel: "Crear Documentos (Post Facturación)", moduloIcon: "🧾" },
    ],
  },
  { tipos: ["Eliminación de Documentos"], opciones: [{ areaKey: "cfo", moduloKey: "elimDoc", moduloLabel: "Eliminar Documento", moduloIcon: "❌" }] },
  { tipos: ["Generar Registro SAP documentos"], opciones: [] },
  { tipos: ["Modificar CAI y/o numero de documento fiscal"], opciones: [] },
  { tipos: ["Ingresos de Tasa decambio"], opciones: [] },
  { tipos: ["Reset Contraseñas CFO"], opciones: [{ areaKey: "__admin__", moduloKey: "resetPasswordCfo", moduloLabel: "Reset Contraseña CFO", moduloIcon: "🔑" }] },
  { tipos: ["Errores en pantalla"], opciones: [] },
  { tipos: ["Reporteria"], opciones: [] },
  { tipos: ["Eliminar, crear o modificar Sales order"], opciones: [{ areaKey: "red", moduloKey: "matriz", moduloLabel: "Matriz de Acción", moduloIcon: "🧮" }] },
  { tipos: ["Eliminar,crear,modificar SaleOrd Especies fiscales"], opciones: [{ areaKey: "cfo", moduloKey: "crearEspecieFiscal", moduloLabel: "Crear Especie Fiscal", moduloIcon: "🛃" }] },
  { tipos: ["Cambio de Canal"], opciones: [{ areaKey: "cfo", moduloKey: "cambioCanal", moduloLabel: "Cambio de Canal", moduloIcon: "📡" }] },
  { tipos: ["Habilitar DEVASl"], opciones: [] },
  { tipos: ["Habilitar Documentos"], opciones: [{ areaKey: "cfo", moduloKey: "habDoc", moduloLabel: "Habilitar Documentos (Nota de Reembolso)", moduloIcon: "✅" }] },
  { tipos: ["Eliminacion de contrarecibo"], opciones: [{ areaKey: "cfo", moduloKey: "contrarecibo", moduloLabel: "Eliminar ContraRecibo", moduloIcon: "🗑️" }] },
  {
    tipos: ["Crear O Actualizar Cliente", "Crear Materiales Proveedor", "Crear proveedores"],
    opciones: [{ areaKey: "cfo", moduloKey: "crearProveedorCliente", moduloLabel: "Crear Proveedor / Cliente", moduloIcon: "🏢" }],
  },
  { tipos: ["Crear Usuario CFO"], opciones: [{ areaKey: "__admin__", moduloKey: "crearUsuarioCfo", moduloLabel: "Crear Usuario CFO", moduloIcon: "👤" }] },
  { tipos: ["Reclasificaciones de Documentos"], opciones: [{ areaKey: "cfo", moduloKey: "reclasificarDocumento", moduloLabel: "Reclasificación de Documentos", moduloIcon: "🔀" }] },
  { tipos: ["Asignar roles CFO"], opciones: [{ areaKey: "__admin__", moduloKey: "asignarRolesCfo", moduloLabel: "Asignar Roles CFO", moduloIcon: "🛡️" }] },
  { tipos: ["Cambios de Componentes y sitios"], opciones: [{ areaKey: "cfo", moduloKey: "cambio", moduloLabel: "Cambio de Componente", moduloIcon: "🔄" }] },
  { tipos: ["Refacturacion de facturas HR CFO"], opciones: [{ areaKey: "cfo", moduloKey: "anulacionFacturas", moduloLabel: "Anulación de Facturas", moduloIcon: "🧾" }] },
  { tipos: ["Ajuste de Ciclos De Facturacion"], opciones: [] },
  { tipos: ["Error en facturacion HR CFO"], opciones: [] },
  { tipos: ["Habilitar para Digitalizar Documentos"], opciones: [{ areaKey: "cfo", moduloKey: "salesorder", moduloLabel: "Habilitar SalesOrder", moduloIcon: "📄" }] },
  { tipos: ["Cambio de Status Fel"], opciones: [] },
  { tipos: ["Anulacion de facturas HR Vieja"], opciones: [] },
  { tipos: ["Refacturacion HR Vieja"], opciones: [] },
  { tipos: ["Anulacion SAP HR Nueva"], opciones: [] },
  { tipos: ["Registro de declaraciones CR"], opciones: [] },
  { tipos: ["Deshabilitar factura HR Vieja"], opciones: [] },
  { tipos: ["Otros"], opciones: [] },
];
