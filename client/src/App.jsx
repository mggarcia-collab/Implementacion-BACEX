import { useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import { areas } from "./areas/index.js";
import { ToastProvider } from "./components/Toast.jsx";
import { AuthProvider, useAuth } from "./auth/AuthContext.jsx";
import Login from "./auth/Login.jsx";
import AdminUsuarios, { meta as adminUsuariosMeta } from "./auth/AdminUsuarios.jsx";
import AdminRolesPermisos, { meta as adminRolesPermisosMeta } from "./auth/AdminRolesPermisos.jsx";
import AdminBitacora, { meta as adminBitacoraMeta } from "./auth/AdminBitacora.jsx";
import ResetPasswordCfo, { meta as resetPasswordCfoMeta } from "./auth/ResetPasswordCfo.jsx";
import CrearUsuarioCfo, { meta as crearUsuarioCfoMeta } from "./auth/CrearUsuarioCfo.jsx";
import AsignarRolesCfo, { meta as asignarRolesCfoMeta } from "./auth/AsignarRolesCfo.jsx";
import CrearPersonaColaborador, { meta as crearPersonaColaboradorMeta } from "./areas/cfo/CrearPersonaColaborador.jsx";
import ActividadReciente from "./components/ActividadReciente.jsx";
import AlertasCampana from "./components/AlertasCampana.jsx";

const ADMIN_KEY = "__admin__";
const BITACORA_KEY = "__bitacora__";

// Color de ícono por área, solo para las tarjetas de primer nivel en Inicio (no para los
// módulos dentro de cada área, que siguen con el dorado/azul por defecto de card-icon).
const AREA_COLORS = {
  cfo: "blue",
  red: "sky",
  errores25: "orange",
  soporte: "purple",
  hojaDeRuta: "teal",
  [ADMIN_KEY]: "purple",
  [BITACORA_KEY]: "teal",
};

function normalizarBusqueda(texto) {
  return (texto || "")
    .toString()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

// Mismo color por área que ya usa el riel colapsado/acordeón del sidebar (mod-icon), para
// que los resultados de la búsqueda se vean consistentes con el resto del menú.
const SIDEBAR_ICON_COLOR = {
  cfo: "blue",
  red: "green",
  errores25: "red",
  hojaDeRuta: "teal",
  soporte: "purple",
  [ADMIN_KEY]: "amber",
};

function saludoSegunHora() {
  const hora = new Date().getHours();
  if (hora < 12) return "Buenos días";
  if (hora < 19) return "Buenas tardes";
  return "Buenas noches";
}

const fechaFormatter = new Intl.DateTimeFormat("es-HN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

// Administración y Bitácora no dependen de permisos por módulo (son todo o nada
// según isAdmin), así que se arman aparte en vez de pasar por el filtro de
// permisos de "areas". Bitácora es su propia área (no un submódulo de
// Administración) porque es de un solo módulo: un clic la abre directo.
const adminArea = {
  label: "Administración",
  modules: {
    usuarios: { ...adminUsuariosMeta, Component: AdminUsuarios },
    rolesPermisos: { ...adminRolesPermisosMeta, Component: AdminRolesPermisos },
    resetPasswordCfo: { ...resetPasswordCfoMeta, Component: ResetPasswordCfo },
    crearUsuarioCfo: { ...crearUsuarioCfoMeta, Component: CrearUsuarioCfo },
    asignarRolesCfo: { ...asignarRolesCfoMeta, Component: AsignarRolesCfo },
    crearPersonaColaborador: { ...crearPersonaColaboradorMeta, Component: CrearPersonaColaborador },
  },
};

const bitacoraArea = {
  label: "Bitácora",
  icon: adminBitacoraMeta.icon,
  modules: {
    bitacora: { ...adminBitacoraMeta, Component: AdminBitacora },
  },
};

function AppShell() {
  const { usuario, logout, hasPermission } = useAuth();
  const saludo = saludoSegunHora();
  const fechaHoy = fechaFormatter.format(new Date());

  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef(null);

  useEffect(() => {
    if (!userMenuOpen) return;
    const handleClickFuera = (e) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickFuera);
    return () => document.removeEventListener("mousedown", handleClickFuera);
  }, [userMenuOpen]);

  const visibleAreas = useMemo(() => {
    const result = {};
    for (const [areaKey, area] of Object.entries(areas)) {
      const visibleModules = Object.fromEntries(
        Object.entries(area.modules).filter(([moduloKey]) => hasPermission(areaKey, moduloKey))
      );
      if (Object.keys(visibleModules).length > 0) {
        result[areaKey] = { ...area, modules: visibleModules };
      }
    }
    return result;
  }, [hasPermission]);

  const areaKeys = Object.keys(visibleAreas);

  // Buscador del sidebar: aplana todas las áreas visibles (+ Administración/Bitácora si es
  // admin) en una sola lista de módulos, para poder encontrar uno por nombre sin tener que
  // saber de antemano en qué área está ni desplegar el acordeón correcto.
  const [sidebarSearch, setSidebarSearch] = useState("");
  const todosLosModulos = useMemo(() => {
    const lista = [];
    const agregarArea = (areaKey, area) => {
      for (const [moduloKey, modulo] of Object.entries(area.modules)) {
        lista.push({ areaKey, areaLabel: area.label, moduloKey, modulo });
      }
    };
    for (const [areaKey, area] of Object.entries(visibleAreas)) agregarArea(areaKey, area);
    if (usuario.isAdmin) {
      agregarArea(ADMIN_KEY, adminArea);
      agregarArea(BITACORA_KEY, bitacoraArea);
    }
    return lista;
  }, [visibleAreas, usuario.isAdmin]);

  const sidebarSearchNormalizado = normalizarBusqueda(sidebarSearch);
  const resultadosBusqueda = sidebarSearchNormalizado
    ? todosLosModulos.filter(({ areaLabel, modulo }) =>
        normalizarBusqueda(modulo.label).includes(sidebarSearchNormalizado) ||
        normalizarBusqueda(areaLabel).includes(sidebarSearchNormalizado)
      )
    : [];
  // Nada seleccionado al entrar: se ve una bienvenida hasta que se elija un módulo
  // puntual desde el sidebar, en vez de aterrizar de una vez en el Panel de Control
  // de la primera área.
  const [activeArea, setActiveArea] = useState(null);
  const [activeModule, setActiveModule] = useState(null);
  // Datos opcionales que un módulo le pasa a otro al navegar (ej. una Referencia Operativa
  // ya conocida, para que el destino la busque solo en vez de que el usuario la reescriba).
  const [navParams, setNavParams] = useState(null);
  const [expandedAreas, setExpandedAreas] = useState(() => new Set());
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Qué área quedó "abierta" dentro de las tarjetas de acceso directo de Inicio,
  // para mostrar sus submódulos ahí mismo en vez de mandar a mirar el sidebar.
  const [homeAreaKey, setHomeAreaKey] = useState(null);
  // Si el área tiene "groups" (ej. CFO), qué grupo quedó abierto dentro de Inicio -- un nivel
  // intermedio entre el área y sus módulos, para que la pantalla no se vea tan llena cuando
  // hay muchos módulos (se navega Área → Grupo → Módulo en vez de Área → Módulo directo).
  const [homeGroupLabel, setHomeGroupLabel] = useState(null);

  const toggleAreaExpand = (areaKey) => {
    setExpandedAreas((prev) => {
      const next = new Set(prev);
      if (next.has(areaKey)) next.delete(areaKey); else next.add(areaKey);
      return next;
    });
  };

  // Clic en un ícono del riel colapsado: siempre abre el sidebar completo con esa
  // área desplegada (a diferencia del acordeón normal, nunca la vuelve a cerrar).
  const handleRailClick = (areaKey) => {
    setSidebarOpen(true);
    setExpandedAreas((prev) => new Set(prev).add(areaKey));
  };

  const handleSelectModule = (areaKey, moduloKey, params = null) => {
    setActiveArea(areaKey);
    setActiveModule(moduloKey);
    setExpandedAreas((prev) => new Set(prev).add(areaKey));
    setNavParams(params);
    setSidebarSearch("");
  };

  const handleExitModule = () => {
    setActiveArea(null);
    setActiveModule(null);
  };

  const isAdminScreen = activeArea === ADMIN_KEY;
  const isBitacoraScreen = activeArea === BITACORA_KEY;
  const currentAreaObj = isAdminScreen
    ? adminArea
    : isBitacoraScreen
      ? bitacoraArea
      : (activeArea ? visibleAreas[activeArea] : null);
  const currentModules = currentAreaObj?.modules || {};
  const mod = currentAreaObj && activeModule ? currentModules[activeModule] : null;
  const ActiveComponent = mod?.Component;

  const renderSubmodulo = (areaKey, moduloKey, modulo) => (
    <div
      key={moduloKey}
      className={`submod-item${activeArea === areaKey && activeModule === moduloKey ? " active" : ""}`}
      onClick={() => handleSelectModule(areaKey, moduloKey)}
    >
      <span className="submod-icon">{modulo.icon}</span>
      <span>{modulo.label}</span>
    </div>
  );

  // Si el área define "groups" (ej. CFO), los módulos se agrupan bajo un encabezado
  // para que una lista larga no se vea como un bloque plano; si no, se listan directo.
  const renderSubmodulos = (areaKey, area) => {
    if (area.groups) {
      return (
        <div className="submod-list">
          {area.groups.map((grupo) => {
            const modulosDelGrupo = grupo.modules.filter((k) => area.modules[k]);
            if (modulosDelGrupo.length === 0) return null;
            return (
              <div key={grupo.label} className="submod-group">
                <div className="submod-group-label">{grupo.label}</div>
                {modulosDelGrupo.map((moduloKey) => renderSubmodulo(areaKey, moduloKey, area.modules[moduloKey]))}
              </div>
            );
          })}
        </div>
      );
    }
    return (
      <div className="submod-list">
        {Object.entries(area.modules).map(([moduloKey, modulo]) => renderSubmodulo(areaKey, moduloKey, modulo))}
      </div>
    );
  };

  return (
    <div className="app">
      <header className="topbar" style={{ display: "grid", gridTemplateColumns: "260px 1fr 260px", alignItems: "center", height: "70px" }}>
        <div className="topbar-left" style={{ position: "relative", display: "flex", alignItems: "center", height: "100%", paddingLeft: "20px" }}>
          <button className="topbar-hamburger" style={{ position: "relative", zIndex: 1 }} onClick={() => setSidebarOpen((prev) => !prev)} title={sidebarOpen ? "Ocultar módulos" : "Mostrar módulos"}>☰</button>
          <div className="brand" style={{ position: "absolute", left: 0, right: 0, justifyContent: "center", pointerEvents: "none" }}>
            <div className="brand-badge">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2 3 6v6c0 5 3.8 8.4 9 10 5.2-1.6 9-5 9-10V6l-9-4Z" />
                <path d="M8.5 12.5h2l1.3-2.6 1.4 4.6 1.3-2h1.5" />
              </svg>
            </div>
            <div className="brand-text">
              <span className="brand-name">IMS</span>
              <span className="brand-subtitle">Incident Management System</span>
            </div>
          </div>
        </div>
        <div className="topbar-center" style={{ justifySelf: "center" }}>
          <button className="topbar-home" onClick={handleExitModule} title="Ir al inicio">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 11.5 12 4l9 7.5" />
              <path d="M5.5 10v9a1 1 0 0 0 1 1H9a1 1 0 0 0 1-1v-4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v4a1 1 0 0 0 1 1h2.5a1 1 0 0 0 1-1v-9" />
            </svg>
            Inicio
          </button>
        </div>
        <div className="topbar-right" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "6px", paddingRight: "20px" }}>
          <AlertasCampana onNavigate={handleSelectModule} />
          <div className="topbar-user" ref={userMenuRef}>
            <button className="topbar-user-trigger" onClick={() => setUserMenuOpen((prev) => !prev)}>
              <span className="topbar-user-name">{usuario.nombreCompleto}</span>
              <div className="topbar-avatar">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 20c0-4.4 3.6-8 8-8s8 3.6 8 8" />
                </svg>
              </div>
              <span className="topbar-user-chevron" style={{ transform: userMenuOpen ? "rotate(180deg)" : "rotate(0deg)" }}>▾</span>
            </button>
            {userMenuOpen && (
              <div className="topbar-user-menu">
                <button className="topbar-user-menu-item" onClick={logout}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                  </svg>
                  Cerrar sesión
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="main">
        {/* SIDEBAR NAVEGACIÓN GLOBAL */}
        {!sidebarOpen && (
          <div className="sidebar-collapsed-rail">
            <div className="sidebar-collapsed-rail-main">
              {visibleAreas.cfo && (
                <div className="mod-icon blue" style={{ cursor: "pointer" }} title="CFO" onClick={() => handleRailClick("cfo")}>📊</div>
              )}
              {visibleAreas.red && (
                <div className="mod-icon green" style={{ cursor: "pointer" }} title="Análisis de Red" onClick={() => handleRailClick("red")}>🔗</div>
              )}
              {visibleAreas.errores25 && (
                <div className="mod-icon red" style={{ cursor: "pointer" }} title="Errores" onClick={() => handleRailClick("errores25")}>⚠️</div>
              )}
              {visibleAreas.hojaDeRuta && (
                <div className="mod-icon teal" style={{ cursor: "pointer" }} title="Hoja de Ruta" onClick={() => handleRailClick("hojaDeRuta")}>🗺️</div>
              )}
              {usuario.isAdmin && (
                <div className="mod-icon amber" style={{ cursor: "pointer" }} title="Administración" onClick={() => handleRailClick(ADMIN_KEY)}>👤</div>
              )}
            </div>
            {/* Soporte queda aparte, pegado abajo del todo (separado con línea), para que no
                se confunda con las áreas de negocio del resto de la lista. Navega directo
                (no abre el sidebar a desplegar un submenú) porque solo tiene un módulo. */}
            {visibleAreas.soporte && (
              <div className="sidebar-collapsed-rail-footer">
                <div className="mod-icon purple" style={{ cursor: "pointer" }} title="Soporte" onClick={() => handleSelectModule("soporte", "incidentes")}>🎫</div>
              </div>
            )}
            {usuario.isAdmin && (
              <div className="mod-icon" style={{ cursor: "pointer" }} title="Bitácora" onClick={() => handleSelectModule(BITACORA_KEY, "bitacora")}>{bitacoraArea.icon}</div>
            )}
          </div>
        )}
        <aside className="sidebar" style={sidebarOpen ? undefined : { display: "none" }}>
        <div className="sidebar-main">
          <div className="sidebar-label">
            <span>Módulos</span>
          </div>

          <div className="sidebar-search">
            <span className="sidebar-search-icon">🔍</span>
            <input
              type="text"
              placeholder="Buscar módulo..."
              value={sidebarSearch}
              onChange={(e) => setSidebarSearch(e.target.value)}
            />
            {sidebarSearch && (
              <button type="button" className="sidebar-search-clear" onClick={() => setSidebarSearch("")} title="Limpiar búsqueda">×</button>
            )}
          </div>

          {sidebarSearchNormalizado ? (
            <div className="sidebar-search-results">
              {resultadosBusqueda.length === 0 ? (
                <div className="sidebar-search-empty">Sin resultados para "{sidebarSearch}"</div>
              ) : (
                resultadosBusqueda.map(({ areaKey, areaLabel, moduloKey, modulo }) => (
                  <div
                    key={`${areaKey}-${moduloKey}`}
                    className={`sidebar-search-item${activeArea === areaKey && activeModule === moduloKey ? " active" : ""}`}
                    onClick={() => handleSelectModule(areaKey, moduloKey)}
                  >
                    <div className={`mod-icon ${SIDEBAR_ICON_COLOR[areaKey] || ""}`}>{modulo.icon}</div>
                    <div className="sidebar-search-item-text">
                      <strong>{modulo.label}</strong>
                      <span>{areaLabel}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <>
          {visibleAreas.cfo && (
            <div>
              <div className={`mod-item m-cfo${activeArea === "cfo" ? " active" : ""}`} onClick={() => toggleAreaExpand("cfo")}>
                <div className="mod-icon blue">📊</div>
                <div className="mod-name"><strong>CFO</strong><span>Finanzas</span></div>
                <div className="mod-chevron" style={{ transform: expandedAreas.has("cfo") ? "rotate(0deg)" : "rotate(-90deg)" }}>▾</div>
              </div>
              {expandedAreas.has("cfo") && renderSubmodulos("cfo", visibleAreas.cfo)}
            </div>
          )}

          {visibleAreas.red && (
            <div>
              <div className={`mod-item m-red${activeArea === "red" ? " active" : ""}`} onClick={() => toggleAreaExpand("red")}>
                <div className="mod-icon green">🔗</div>
                <div className="mod-name"><strong>Análisis de Red</strong><span>Conectividad</span></div>
                <div className="mod-chevron" style={{ transform: expandedAreas.has("red") ? "rotate(0deg)" : "rotate(-90deg)" }}>▾</div>
              </div>
              {expandedAreas.has("red") && renderSubmodulos("red", visibleAreas.red)}
            </div>
          )}

          {visibleAreas.errores25 && (
            <div>
              <div className={`mod-item m-err${activeArea === "errores25" ? " active" : ""}`} onClick={() => toggleAreaExpand("errores25")}>
                <div className="mod-icon red">⚠️</div>
                <div className="mod-name">
                  <strong>Errores <span className="badge">25+</span></strong>
                  <span>Seguimiento</span>
                </div>
                <div className="mod-chevron" style={{ transform: expandedAreas.has("errores25") ? "rotate(0deg)" : "rotate(-90deg)" }}>▾</div>
              </div>
              {expandedAreas.has("errores25") && renderSubmodulos("errores25", visibleAreas.errores25)}
            </div>
          )}

          {visibleAreas.hojaDeRuta && (
            <div>
              <div className={`mod-item m-hojaDeRuta${activeArea === "hojaDeRuta" ? " active" : ""}`} onClick={() => toggleAreaExpand("hojaDeRuta")}>
                <div className="mod-icon teal">🗺️</div>
                <div className="mod-name"><strong>Hoja de Ruta</strong><span>Trámites y gestiones</span></div>
                <div className="mod-chevron" style={{ transform: expandedAreas.has("hojaDeRuta") ? "rotate(0deg)" : "rotate(-90deg)" }}>▾</div>
              </div>
              {expandedAreas.has("hojaDeRuta") && renderSubmodulos("hojaDeRuta", visibleAreas.hojaDeRuta)}
            </div>
          )}

          {usuario.isAdmin && (
            <div>
              <div className={`mod-item${isAdminScreen ? " active" : ""}`} onClick={() => toggleAreaExpand(ADMIN_KEY)}>
                <div className="mod-icon amber">👤</div>
                <div className="mod-name"><strong>Administración</strong><span>Usuarios y permisos</span></div>
                <div className="mod-chevron" style={{ transform: expandedAreas.has(ADMIN_KEY) ? "rotate(0deg)" : "rotate(-90deg)" }}>▾</div>
              </div>
              {expandedAreas.has(ADMIN_KEY) && renderSubmodulos(ADMIN_KEY, adminArea)}
            </div>
          )}

          {usuario.isAdmin && (
            <div
              className={`mod-item${isBitacoraScreen ? " active" : ""}`}
              onClick={() => handleSelectModule(BITACORA_KEY, "bitacora")}
            >
              <div className="mod-icon">{bitacoraArea.icon}</div>
              <div className="mod-name"><strong>Bitácora</strong><span>{bitacoraArea.modules.bitacora.desc}</span></div>
            </div>
          )}
            </>
          )}
        </div>

        {/* Soporte queda aparte, pegado abajo del todo (separado con línea), para que no se
            confunda con las áreas de negocio del resto de la lista. Como solo tiene un único
            módulo (Incidentes), el botón navega directo en vez de desplegar un submenú con
            un solo renglón redundante. */}
        {visibleAreas.soporte && (
          <div className="sidebar-footer">
            <div
              className={`mod-item m-soporte${activeArea === "soporte" ? " active" : ""}`}
              onClick={() => handleSelectModule("soporte", "incidentes")}
            >
              <div className="mod-icon purple">🎫</div>
              <div className="mod-name"><strong>Soporte</strong><span>Incidentes</span></div>
            </div>
          </div>
        )}
        </aside>

        <main className="content" style={{ position: "relative" }}>
          {areaKeys.length === 0 && !usuario.isAdmin ? (
            <div className="panel" style={{ position: "relative" }}>
              <div className="panel-header">
                <h1>Sin módulos asignados</h1>
                <p>Todavía no tienes acceso a ningún módulo. Pídele a un administrador que te asigne permisos.</p>
              </div>
            </div>
          ) : !mod ? (
            <div className="panel" style={{ position: "relative" }}>
              <div style={{
                position: "absolute", top: "50%", left: "50%", transform: "translate(-50%, -50%)",
                zIndex: 0, opacity: 0.08, pointerEvents: "none", userSelect: "none",
                width: "420px", height: "420px", display: "flex", justifyContent: "center", alignItems: "center"
              }}>
                <img src="/vesta-logo.png" alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
              </div>
              <div className="home-hero" style={{ position: "relative", zIndex: 1 }}>
                <svg className="home-hero-skyline" viewBox="0 0 360 140" preserveAspectRatio="xMaxYMax slice" aria-hidden="true">
                  <rect x="20" y="70" width="28" height="70" fill="white" />
                  <rect x="54" y="45" width="24" height="95" fill="white" />
                  <rect x="84" y="85" width="22" height="55" fill="white" />
                  <rect x="112" y="30" width="26" height="110" fill="white" />
                  <rect x="123" y="14" width="4" height="16" fill="white" />
                  <rect x="144" y="60" width="24" height="80" fill="white" />
                  <rect x="174" y="92" width="20" height="48" fill="white" />
                  <rect x="200" y="50" width="26" height="90" fill="white" />
                  <rect x="232" y="75" width="22" height="65" fill="white" />
                  <rect x="260" y="38" width="24" height="102" fill="white" />
                  <rect x="271" y="20" width="4" height="18" fill="white" />
                  <rect x="290" y="65" width="22" height="75" fill="white" />
                  <rect x="318" y="88" width="26" height="52" fill="white" />
                </svg>
                <h1>{saludo}{usuario.nombreCompleto ? `, ${usuario.nombreCompleto}` : ""}</h1>
                <p>Panel central de gestión y operaciones <span style={{ opacity: 0.6 }}>|</span> <span style={{ textTransform: "capitalize" }}>{fechaHoy}</span></p>
              </div>

              {(() => {
                const todasAreas = [
                  ...Object.entries(visibleAreas),
                  ...(usuario.isAdmin ? [[ADMIN_KEY, adminArea], [BITACORA_KEY, bitacoraArea]] : []),
                ];
                const areaAbierta = todasAreas.find(([areaKey]) => areaKey === homeAreaKey);

                if (areaAbierta) {
                  const [areaKey, area] = areaAbierta;

                  // Si el área agrupa sus módulos (ej. CFO), se navega Área → Grupo → Módulo en
                  // vez de mostrar los 14+ módulos de una sola vez; áreas sin "groups" (ej. HR)
                  // siguen mostrando sus módulos directo, como antes.
                  if (area.groups) {
                    const grupoAbierto = area.groups.find((g) => g.label === homeGroupLabel);

                    if (grupoAbierto) {
                      const modulosDelGrupo = grupoAbierto.modules.filter((k) => area.modules[k]);
                      return (
                        <div style={{ position: "relative", zIndex: 1 }}>
                          <button className="back-btn" onClick={() => setHomeGroupLabel(null)} style={{ marginBottom: "12px" }}>← {grupoAbierto.label}</button>
                          <div className="home-grid">
                            {modulosDelGrupo.map((moduloKey) => {
                              const modulo = area.modules[moduloKey];
                              return (
                                <div
                                  key={moduloKey}
                                  className={`home-card${modulo.kind === "danger" ? " danger" : ""}`}
                                  onClick={() => handleSelectModule(areaKey, moduloKey)}
                                >
                                  <div className={`card-icon${modulo.kind === "danger" ? " red" : ""}`}>{modulo.icon}</div>
                                  <div className="card-text">
                                    <h4>{modulo.label}</h4>
                                    <p>{modulo.desc}</p>
                                  </div>
                                  <div className="card-arr">›</div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div style={{ position: "relative", zIndex: 1 }}>
                        <button className="back-btn" onClick={() => setHomeAreaKey(null)} style={{ marginBottom: "12px" }}>← {area.label}</button>
                        <div className="home-grid">
                          {area.groups.map((grupo) => {
                            const modulosDelGrupo = grupo.modules.filter((k) => area.modules[k]);
                            if (modulosDelGrupo.length === 0) return null;
                            const iconoGrupo = area.modules[modulosDelGrupo[0]]?.icon || "📁";
                            return (
                              <div key={grupo.label} className="home-card" onClick={() => setHomeGroupLabel(grupo.label)}>
                                <div className="card-icon">{iconoGrupo}</div>
                                <div className="card-text">
                                  <h4>{grupo.label}</h4>
                                  <p>{modulosDelGrupo.length} módulo{modulosDelGrupo.length !== 1 ? "s" : ""}</p>
                                </div>
                                <div className="card-arr">›</div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div style={{ position: "relative", zIndex: 1 }}>
                      <button className="back-btn" onClick={() => setHomeAreaKey(null)} style={{ marginBottom: "12px" }}>← {area.label}</button>
                      <div className="home-grid">
                        {Object.entries(area.modules).map(([moduloKey, modulo]) => (
                          <div
                            key={moduloKey}
                            className={`home-card${modulo.kind === "danger" ? " danger" : ""}`}
                            onClick={() => handleSelectModule(areaKey, moduloKey)}
                          >
                            <div className={`card-icon${modulo.kind === "danger" ? " red" : ""}`}>{modulo.icon}</div>
                            <div className="card-text">
                              <h4>{modulo.label}</h4>
                              <p>{modulo.desc}</p>
                            </div>
                            <div className="card-arr">›</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }

                return (
                  <div className="home-grid" style={{ position: "relative", zIndex: 1 }}>
                    {todasAreas.map(([areaKey, area]) => (
                      <div
                        key={areaKey}
                        className="home-card"
                        onClick={() => areaKey === BITACORA_KEY
                          ? handleSelectModule(BITACORA_KEY, "bitacora")
                          : (() => { setHomeAreaKey(areaKey); setHomeGroupLabel(null); })()
                        }
                      >
                        <div className={`card-icon ${AREA_COLORS[areaKey] || ""}`}>{area.icon || "👤"}</div>
                        <div className="card-text">
                          <h4>{area.label}</h4>
                          <p>{Object.keys(area.modules).length} módulo{Object.keys(area.modules).length !== 1 ? "s" : ""}</p>
                        </div>
                        <div className="card-arr">›</div>
                      </div>
                    ))}
                  </div>
                );
              })()}

              <ActividadReciente
                limite={10}
                onVerTodo={usuario.isAdmin ? () => handleSelectModule(BITACORA_KEY, "bitacora") : undefined}
              />
            </div>
          ) : (
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", marginBottom: "10px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <button className="back-btn" onClick={handleExitModule} title="Salir" style={{ fontSize: "18px", lineHeight: 1 }}>←</button>
                  <div className="breadcrumb">
                    {currentAreaObj.label === mod.label ? <span>{mod.label}</span> : <>{currentAreaObj.label} › <span>{mod.label}</span></>}
                  </div>
                </div>
                {usuario?.isAdmin && !(activeArea === "soporte" && activeModule === "incidentes") && (
                  <button
                    type="button"
                    className="btn soft"
                    onClick={() => handleSelectModule("soporte", "incidentes")}
                    title="Ir a la pantalla de Tickets de Soporte"
                    style={{ padding: "8px 16px", fontSize: "13px" }}
                  >
                    🎫 Tickets
                  </button>
                )}
              </div>

              <div className="panel" style={{ position: "relative" }}>
                {/* Watermark */}
                <div style={{
                  position: "absolute", bottom: "15px", right: "25px", zIndex: 0, opacity: 0.15,
                  pointerEvents: "none", userSelect: "none", width: "160px", height: "160px",
                  display: "flex", justifyContent: "center", alignItems: "center"
                }}>
                  <img src="/vesta-logo.png" alt="Vesta Watermark" style={{ width: "100%", height: "100%", objectFit: "contain", mixBlendMode: "darken" }} />
                </div>

                <div style={{ position: "relative", zIndex: 1 }}>
                  <ActiveComponent onNavigate={handleSelectModule} navParams={navParams} />
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function AuthGate() {
  const { usuario } = useAuth();
  return usuario ? <AppShell /> : <Login />;
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <AuthGate />
      </AuthProvider>
    </ToastProvider>
  );
}
