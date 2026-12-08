import { useState } from "react";
import { INCIDENTE_MODULOS } from "./incidenteModulos.js";

const URL_INCIDENTES = "https://link.vesta-accelerate.com/incidentes-sistemas/0f86d54a-15e7-48b4-af10-1081e32cc009/Interno/a4b6ba0d-2ae0-48b1-b33e-26a58b5384d6";

export const meta = {
  label: "Incidentes",
  icon: "🎫",
  desc: "Tickets de Incidentes de Sistemas",
};

// Al generarse un ticket, Marilyn/Kleimer ven el tipo de incidente en el iframe y usan esta
// guía para saltar directo al módulo de BAC-EX con el que se responde, en vez de adivinar o
// recorrer el sidebar. Ver incidenteModulos.js para el catálogo completo tipo -> módulo.
// Mientras no se terminen de definir el resto de módulos, la guía solo muestra los tipos que
// ya tienen módulo asignado (los que quedaron con opciones: [] en incidenteModulos.js se
// ocultan por ahora; para volver a mostrarlos completos basta con quitar este .filter).
const TIPOS_CON_MODULO = INCIDENTE_MODULOS.filter((fila) => fila.opciones.length > 0);

export default function Incidentes({ onNavigate }) {
  const [guiaAbierta, setGuiaAbierta] = useState(false);

  return (
    <div style={{ display: "flex", gap: guiaAbierta ? "10px" : 0, height: "calc(100vh - 170px)" }}>
      <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
        <button
          type="button"
          onClick={() => setGuiaAbierta((v) => !v)}
          title="Guía: tipo de incidente → módulo de BAC-EX"
          style={{
            position: "absolute", top: "-26px", right: "44px", zIndex: 3,
            display: "flex", alignItems: "center", gap: "6px",
            padding: "0 10px", height: "26px", borderRadius: "6px",
            background: guiaAbierta ? "#1f3651" : "rgba(255,255,255,0.9)",
            color: guiaAbierta ? "#fff" : "#1f3651",
            border: "1px solid #1f3651", fontSize: "12px", fontWeight: "600", cursor: "pointer"
          }}
        >
          📋 Guía de módulos
        </button>
        <a
          href={URL_INCIDENTES}
          target="_blank"
          rel="noopener noreferrer"
          title="Abrir en una pestaña aparte"
          style={{
            position: "absolute", top: "-26px", right: "10px", zIndex: 2,
            display: "flex", alignItems: "center", justifyContent: "center",
            width: "26px", height: "26px", borderRadius: "6px",
            background: "rgba(255,255,255,0.9)", color: "#697386", textDecoration: "none",
            border: "1px solid #e3e8ee", fontSize: "13px"
          }}
        >
          ↗
        </a>

        <iframe
          src={URL_INCIDENTES}
          title={meta.label}
          style={{ width: "100%", height: "100%", border: "none", background: "white" }}
        />
      </div>

      {guiaAbierta && (
        <div style={{
          width: "340px", flexShrink: 0, overflowY: "auto",
          background: "#fff", border: "1px solid #dcdfe6", borderRadius: "8px",
        }}>
          <div style={{
            position: "sticky", top: 0, background: "#1f3651", color: "#fff",
            padding: "10px 14px", fontSize: "13px", fontWeight: "700",
            display: "flex", justifyContent: "space-between", alignItems: "center"
          }}>
            Tipo de Incidente → Módulo de BAC-EX
            <span style={{ cursor: "pointer", fontWeight: "400" }} onClick={() => setGuiaAbierta(false)}>✕</span>
          </div>
          <div>
            {TIPOS_CON_MODULO.map((fila, i) => (
              <div
                key={fila.tipos.join("|")}
                style={{
                  padding: "8px 14px", fontSize: "12.5px",
                  borderBottom: i < TIPOS_CON_MODULO.length - 1 ? "1px solid #f0f2f5" : "none",
                }}
              >
                <div style={{ color: "#1a1f36", marginBottom: "3px" }}>{fila.tipos.join(" / ")}</div>
                <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                  {fila.opciones.map((op) => (
                    <div
                      key={`${op.areaKey}.${op.moduloKey}`}
                      onClick={() => {
                        onNavigate?.(op.areaKey, op.moduloKey);
                        setGuiaAbierta(false);
                      }}
                      style={{ color: "#1f3651", fontWeight: "600", cursor: "pointer" }}
                    >
                      {op.moduloIcon} {op.moduloLabel} ↗
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
