import express from 'express'
import cors from 'cors'
import path from 'path'
import { fileURLToPath } from 'url'
import dotenv from 'dotenv'
import swaggerUi from 'swagger-ui-express'
import { Agent, setGlobalDispatcher, fetch as undiciFetch } from 'undici'
import { openapiSpec } from './docs/openapiSpec.js'

// El fetch() global NATIVO de Node (el que usan todas las rutas sin importar nada especial)
// no comparte dispatcher con el paquete "undici" instalado aparte -- setGlobalDispatcher()
// por sí solo NO le afecta (confirmado probándolo). Por eso se reemplaza fetch global
// completo por el de "undici", que sí respeta esta configuración.
//
// El motivo del cambio: undici usa por defecto un timeout de conexión de solo 10s
// (connectTimeout). Las llamadas a cfows.azurewebsites.net a veces tardan más que eso en
// responder la primera vez (el App Service "duerme" tras un rato sin tráfico y debe
// "despertar"), lo que antes se veía como un "Error interno del servidor" (TypeError: fetch
// failed / ConnectTimeoutError) sin que hubiera ningún bug real en el código. Se sube a 30s
// para casi siempre esperar lo suficiente, pero sigue acotado para no dejar una petición
// colgada para siempre si Azure de verdad está caído.
setGlobalDispatcher(new Agent({ connectTimeout: 30000 }));
globalThis.fetch = undiciFetch;

const app = express()
import cfoRoutes from './routes/Cfo.routes.js'
import hrRoutes from './routes/Hr.routes.js'
import analisisRoutes from './routes/Analisis.routes.js'
import seguimientoRoutes from './routes/Seguimiento.routes.js'
import authRoutes from './routes/Auth.routes.js'
import actividadRoutes from './routes/Actividad.routes.js'
import personasRoutes from './routes/Personas.routes.js'
import cajaChicaRoutes from './routes/CajaChica.routes.js'
import negociacionMaterialesRoutes from './routes/NegociacionMateriales.routes.js'
import webhooksRoutes from './routes/Webhooks.routes.js'
import resetPasswordCfoRoutes from './routes/ResetPasswordCfo.routes.js'
import crearUsuarioCfoRoutes from './routes/CrearUsuarioCfo.routes.js'
import asignarRolesCfoRoutes from './routes/AsignarRolesCfo.routes.js'
import eliminarGestionReferenciaRoutes from './routes/EliminarGestionReferencia.routes.js'
import crearPersonaColaboradorRoutes from './routes/CrearPersonaColaborador.routes.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const clienteDist = path.join(__dirname, '../client/dist')

// Ruta explícita (no relativa al directorio actual) para que las variables de entorno
// se carguen igual sin importar desde dónde se arranque el proceso (pm2, un servicio de
// Windows, doble clic, etc. suelen usar un cwd distinto al de esta carpeta).
dotenv.config({ path: path.join(__dirname, '.env') })

const port = process.env.PORT || 3000

app.use(express.json()); //para que acepte jsons

// El check de CORS solo aplica a /api: el cliente y el servidor viven en el mismo origen
// en producción, así que los assets estáticos (JS/CSS) no deben pasar por esta validación
// (el navegador les manda un header Origin por el atributo "crossorigin" del build de Vite,
// y si se aplicara aquí, el checkeo de "solo localhost" los rechazaría con 500 en producción).
// PUBLIC_URL es el FQDN público del host (ej. Azure App Service/Container Apps, que no lo
// inyecta solo): hay que definirlo a mano en la configuración del servicio.
// El rango de IP privada cubre el acceso por red local/VPN (ej. http://192.168.x.x:puerto)
// cuando el servidor corre en una PC dentro de la oficina en vez de en la nube.
const origenesPermitidos = [
    /^http:\/\/localhost:\d+$/,
    /^http:\/\/(192\.168|10\.|172\.(1[6-9]|2\d|3[0-1]))\.[\d.]+:\d+$/
];
if (process.env.PUBLIC_URL) origenesPermitidos.push(process.env.PUBLIC_URL);

const corsOptions = cors({
    origin: (origin, callback) => {
        const permitido = !origin || origenesPermitidos.some((o) =>
            o instanceof RegExp ? o.test(origin) : o === origin
        );
        if (permitido) {
            callback(null, true);
        } else {
            callback(new Error("Origen no permitido por CORS"));
        }
    },
    credentials: true
})

app.use('/api/auth', corsOptions, authRoutes);
app.use('/api/auth', corsOptions, personasRoutes);
// Va primero en la cadena de '/api': todos los demás routers de abajo hacen
// app.use(requireAuth) SIN restringir ruta, así que si webhooksRoutes se montara
// después, cualquiera de ellos interceptaría la petición del webhook (sin sesión)
// con un 401 antes de que llegara a su propia ruta. No pasa por requireAuth porque
// lo llama un flujo externo (Power Automate), no un usuario logueado en BAC-EX;
// se protege con su propio secreto dentro de la ruta (ver Webhooks.routes.js).
app.use('/api', corsOptions, webhooksRoutes);
app.use('/api', corsOptions, cfoRoutes);
app.use('/api', corsOptions, hrRoutes);
app.use('/api', corsOptions, analisisRoutes);
app.use('/api', corsOptions, seguimientoRoutes);
app.use('/api', corsOptions, actividadRoutes);
app.use('/api', corsOptions, cajaChicaRoutes);
app.use('/api', corsOptions, negociacionMaterialesRoutes);
app.use('/api', corsOptions, resetPasswordCfoRoutes);
app.use('/api', corsOptions, crearUsuarioCfoRoutes);
app.use('/api', corsOptions, asignarRolesCfoRoutes);
app.use('/api', corsOptions, eliminarGestionReferenciaRoutes);
app.use('/api', corsOptions, crearPersonaColaboradorRoutes);

// Documentación Swagger de los métodos que IMS expone para que OTROS sistemas se integren
// con nosotros (ej. /api/Bitacora/Create), igual al estilo en que el equipo de sistemas
// documenta cfows en https://cfows.azurewebsites.net/swagger/index.html. Va antes del
// catch-all de abajo porque "/swagger" no empieza con "/api" y, si no, la pantalla del
// cliente web se lo comería primero.
// swagger-ui-express sirve, dentro de sus archivos estáticos, su PROPIO index.html genérico
// (sin nuestro contrato, apunta de ejemplo a Swagger Petstore). Si alguien entra por la URL
// exacta ".../swagger/index.html" (como en cfows), ese archivo estático la intercepta antes
// de llegar a swaggerUi.setup(). Por eso esta ruta exacta va primero, así gana siempre.
app.get('/swagger/index.html', swaggerUi.setup(openapiSpec));
app.use('/swagger', swaggerUi.serveFiles(openapiSpec));

// En producción, el mismo servidor sirve el build del cliente (client/dist), evitando
// tener que desplegar y configurar dos servicios/dominios separados.
app.use(express.static(clienteDist));
app.get(/^(?!\/api).*/, (req, res) => {
    res.sendFile(path.join(clienteDist, 'index.html'));
});

app.listen(port, () => {
    console.log(`servidor corriendo ${port}`)
})