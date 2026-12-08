// Copia en el servidor de client/src/areas/soporte/incidenteModulos.js -- mismo catálogo
// "Tipo de Incidente -> Módulo(s) de BAC-EX", pero usado aquí para que el webhook de tickets
// (Webhooks.routes.js) pueda detectar, con solo el asunto del correo, qué módulo sugerir en la
// notificación de la campana, sin depender de que el usuario abra la guía manualmente.
// No se comparte un import porque client/ y server/ son dos proyectos Node independientes --
// hay que mantener ambos archivos sincronizados a mano cuando se agregue/cambie un tipo.
export const INCIDENTE_MODULOS = [
  {
    tipos: ["Creación de Documentos"],
    opciones: [
      { areaKey: "cfo", moduloKey: "docProvisionalNic", moduloLabel: "Crear Documento Provisional" },
      { areaKey: "cfo", moduloKey: "crearDocumentosPostFacturacion", moduloLabel: "Crear Documentos (Post Facturación)" },
    ],
  },
  { tipos: ["Eliminación de Documentos"], opciones: [{ areaKey: "cfo", moduloKey: "elimDoc", moduloLabel: "Eliminar Documento" }] },
  { tipos: ["Generar Registro SAP documentos"], opciones: [] },
  { tipos: ["Modificar CAI y/o numero de documento fiscal"], opciones: [] },
  { tipos: ["Ingresos de Tasa decambio"], opciones: [] },
  { tipos: ["Reset Contraseñas CFO"], opciones: [{ areaKey: "__admin__", moduloKey: "resetPasswordCfo", moduloLabel: "Reset Contraseña CFO" }] },
  { tipos: ["Errores en pantalla"], opciones: [] },
  { tipos: ["Reporteria"], opciones: [] },
  { tipos: ["Eliminar, crear o modificar Sales order"], opciones: [{ areaKey: "red", moduloKey: "matriz", moduloLabel: "Matriz de Acción" }] },
  { tipos: ["Eliminar,crear,modificar SaleOrd Especies fiscales"], opciones: [{ areaKey: "cfo", moduloKey: "crearEspecieFiscal", moduloLabel: "Crear Especie Fiscal" }] },
  { tipos: ["Cambio de Canal"], opciones: [{ areaKey: "cfo", moduloKey: "cambioCanal", moduloLabel: "Cambio de Canal" }] },
  { tipos: ["Habilitar DEVASl"], opciones: [] },
  { tipos: ["Habilitar Documentos"], opciones: [{ areaKey: "cfo", moduloKey: "habDoc", moduloLabel: "Habilitar Documentos (Nota de Reembolso)" }] },
  { tipos: ["Eliminacion de contrarecibo"], opciones: [{ areaKey: "cfo", moduloKey: "contrarecibo", moduloLabel: "Eliminar ContraRecibo" }] },
  {
    tipos: ["Crear O Actualizar Cliente", "Crear Materiales Proveedor", "Crear proveedores"],
    opciones: [{ areaKey: "cfo", moduloKey: "crearProveedorCliente", moduloLabel: "Crear Proveedor / Cliente" }],
  },
  { tipos: ["Crear Usuario CFO"], opciones: [{ areaKey: "__admin__", moduloKey: "crearUsuarioCfo", moduloLabel: "Crear Usuario CFO" }] },
  { tipos: ["Reclasificaciones de Documentos"], opciones: [{ areaKey: "cfo", moduloKey: "reclasificarDocumento", moduloLabel: "Reclasificación de Documentos" }] },
  { tipos: ["Asignar roles CFO"], opciones: [{ areaKey: "__admin__", moduloKey: "asignarRolesCfo", moduloLabel: "Asignar Roles CFO" }] },
  { tipos: ["Cambios de Componentes y sitios"], opciones: [{ areaKey: "cfo", moduloKey: "cambio", moduloLabel: "Cambio de Componente" }] },
  { tipos: ["Refacturacion de facturas HR CFO"], opciones: [{ areaKey: "cfo", moduloKey: "anulacionFacturas", moduloLabel: "Anulación de Facturas" }] },
  { tipos: ["Ajuste de Ciclos De Facturacion"], opciones: [] },
  { tipos: ["Error en facturacion HR CFO"], opciones: [] },
  { tipos: ["Habilitar para Digitalizar Documentos"], opciones: [{ areaKey: "cfo", moduloKey: "salesorder", moduloLabel: "Habilitar SalesOrder" }] },
  { tipos: ["Cambio de Status Fel"], opciones: [] },
  { tipos: ["Anulacion de facturas HR Vieja"], opciones: [] },
  { tipos: ["Refacturacion HR Vieja"], opciones: [] },
  { tipos: ["Anulacion SAP HR Nueva"], opciones: [] },
  { tipos: ["Registro de declaraciones CR"], opciones: [] },
  { tipos: ["Deshabilitar factura HR Vieja"], opciones: [] },
  { tipos: ["Otros"], opciones: [] },
];

function normalizar(texto) {
    return String(texto || "")
        .toUpperCase()
        .normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

// Busca, dentro del asunto del correo de un ticket nuevo, el tipo de incidente que el usuario
// seleccionó al crearlo, y devuelve la primera opción de módulo sugerida (o null si el asunto
// no contiene ningún tipo conocido, o el tipo encontrado no tiene módulo asignado todavía).
// No se conoce aún el formato exacto del asunto que mandará el flujo de Power Automate, así que
// se usa coincidencia por substring (normalizado) en vez de un formato fijo -- más tolerante
// mientras no haya correos reales con los que probar el formato real.
export function detectarModuloSugerido(asunto) {
    const normalizado = normalizar(asunto);
    if (!normalizado) return null;
    for (const fila of INCIDENTE_MODULOS) {
        const coincide = fila.tipos.some((t) => normalizado.includes(normalizar(t)));
        if (coincide && fila.opciones.length > 0) {
            return fila.opciones[0];
        }
    }
    return null;
}
