# Carga mínima de la demo en el servidor

`seed-demo-servidor.mjs` carga, por la API del gateway (la misma que usa el frontend):

- **Hilandería Pima, Tejeduría Andina y Tintorería Índigo**, cada una con 1 administrador, 2 operarios y 2 máquinas.
- **5 lotes disponibles, solo en Pima**, registrados por su primer operario.

No crea transferencias, transformaciones, divisiones, controles de calidad ni fallas, ni una cuarta empresa.
No crea ni modifica al Dueño de Licencia. No usa dependencias externas (Node 18 o posterior).

## Antes de empezar

1. **El Dueño de Licencia tiene que estar activo** (poder iniciar sesión). Al arrancar, `organization` crea la
   licencia y una **invitación** para `TRAZATEX_OWNER_EMAIL` con nombre `TRAZATEX_OWNER_NAME`; la cuenta existe
   cuando se acepta esa invitación (vence a los 7 días; si venció y no hay dueño activo, reiniciar
   `organization` emite otra).
2. **`TRAZATEX_MAIL_BLOCKED_DOMAINS` debe incluir el dominio de los correos** en el `.env` del servidor
   (p. ej. `upc.pe`). Si lo cambias: `docker compose -f compose.yaml -f compose.aws.yaml up -d notification`.
   La comparación es del dominio exacto: `upc.pe` no cubre `alumnos.upc.pe`.
3. **`CHEQUEA_API_TOKEN` configurado y 3 RUC reales, ACTIVOS y HABIDOS**: el sistema valida cada RUC al
   registrar la empresa. Los del ejemplo son ficticios y serán rechazados.
4. **Licencia con capacidad**: `TRAZATEX_LICENSE_MAX_COMPANIES` de al menos 4 (3 de la carga y la que crees en
   vivo) y `TRAZATEX_LICENSE_MAX_USERS_PER_COMPANY` de al menos 3.
5. **Node** en la instancia (`bootstrap-ec2.sh` no lo instala): `sudo apt-get install -y nodejs`.

## Configuración

Copia `seed-demo-servidor.ejemplo.json` **fuera del repositorio** y edítala; el script se niega a leer una
configuración que esté dentro de un repositorio git.

| Campo | Contenido |
|---|---|
| `baseUrl` | Dirección pública, sin `/api` (el script la añade). `https` obligatorio salvo en `127.0.0.1` |
| `duenoLicencia.correo` | El valor de `TRAZATEX_OWNER_EMAIL` |
| `empresas` | Exactamente 3, en orden. La primera es la que recibe los lotes |
| `empresas[].nombre`, `ruc`, `actividades` | Actividades: `SPINNING`, `WEAVING`, `DYEING`, `FINISHING`, `CUTTING`, `SEWING`, `BRAND` |
| `empresas[].administrador` | `nombres`, `apellidos`, `correo` |
| `empresas[].operarios` | Exactamente 2: `nombres`, `apellidos`, `correo`, `puesto` (opcional) |
| `empresas[].maquinas` | Exactamente 2: `codigo`, `nombre`, `tipo` |
| `lotes` | Exactamente 5: `nombre`, `material`, `kilos` (≥ 0,1), `origen`, `proveedor`, `caracteristicas`, `composicion` (`nombre`, `porcentaje`; suma 100) |

La configuración **no admite contraseñas**: se rechaza cualquier campo de contraseña o token.

## Uso

Desde la raíz del repositorio, en una terminal interactiva:

```bash
# Solo lectura
node scripts/aws/seed-demo-servidor.mjs estado --config ~/trazatex-seed/config.json

# Escribe
node scripts/aws/seed-demo-servidor.mjs cargar --config ~/trazatex-seed/config.json --confirmo-produccion

# Alternativa: una contraseña distinta por cuenta, guardada en un archivo con permisos 600
node scripts/aws/seed-demo-servidor.mjs cargar --config ~/trazatex-seed/config.json --confirmo-produccion \
  --contrasenas-aleatorias --salida-credenciales ~/trazatex-seed/credenciales.json
```

`cargar` muestra el destino, pide `S/N`, la contraseña del Dueño y **una sola vez** (con confirmación) la
contraseña demo de las 9 cuentas: mínimo 8 caracteres, máximo 72 bytes y, con `HIBP_ENABLED=true`, que no
figure en filtraciones conocidas.

| Opción | Efecto |
|---|---|
| `--compose a.yaml,b.yaml` | Archivos de compose (por defecto `compose.yaml,compose.aws.yaml`) |
| `--project NOMBRE` | Proyecto de compose (por defecto `trazatex-platform`; compruébalo con `docker compose ls`) |
| `--env-file RUTA` | Archivo de variables distinto de `.env` |
| `--contrasenas-aleatorias --salida-credenciales RUTA` | Una contraseña por cuenta, guardadas en RUTA (permisos 600, fuera del repositorio), sin mostrarlas |
| `--permitir-envio-real` | Continúa aunque haya correos sin bloquear. **Se pueden enviar correos reales** |

La contraseña del Dueño también puede venir de la variable de sesión `TRAZATEX_OWNER_PASSWORD`
(por ejemplo `read -rs TRAZATEX_OWNER_PASSWORD && export TRAZATEX_OWNER_PASSWORD`, y `unset` al terminar).

## Qué esperar

1. Comprueba la protección de correos. Si algún dominio no está bloqueado, se detiene **antes de crear nada**.
2. Empresas → administradores → máquinas → operarios → lotes de Pima, un paso por línea.
3. Resumen por empresa (usuarios con rol y correo, máquinas, lotes con kilos), sin contraseñas.
4. Estado de los correos en `deferred_email`: `UNDELIVERABLE` (bloqueados) o `PENDING` si SendGrid no está
   configurado. Si alguno figura `SENT`, termina con error.

Tarda alrededor de un minuto: deja 600 ms entre peticiones para no pasar de 120 por minuto y por usuario.

## Reanudar o repetir

Vuelve a ejecutar el mismo comando **con la misma contraseña** (o el mismo archivo de credenciales). Consulta
antes de crear: las empresas se reconocen por RUC y nombre, las personas por correo, las máquinas por código o
nombre y los lotes por nombre (también los que ya salieron en una transferencia).

- **No cambies de modo** entre ejecuciones (contraseña única ↔ aleatorias).
- **Ante un 401 se detiene sin reintentar.** Con 3 intentos fallidos la cuenta se bloquea 15 minutos: revisa la
  contraseña antes de repetir. El bloqueo (HTTP 423) también detiene el script.
- Las invitaciones vencen a los 7 días. La de un operario se puede reemitir repitiendo la carga; la de un
  **administrador** de una empresa sin otro administrador no tiene reemisión por API: completa la carga dentro
  de ese plazo.
- El script no borra ni edita nada. Un dato mal escrito en una ejecución anterior se queda como está.

## Endpoints usados

Todos bajo `/api` en el gateway.

| Paso | Endpoint | Quién |
|---|---|---|
| Sesión | `POST /auth/login` | cada cuenta |
| Licencia y empresas | `GET /license`, `GET /companies`, `POST /companies` (crea la empresa e invita a su administrador) | Dueño |
| Invitaciones | `GET /invitations`, `POST /invitations/operators` | Dueño / Administrador |
| Aceptar invitación | `POST /invitations/{token}/accept` | público |
| Usuarios | `GET /users` | Administrador |
| Máquinas | `GET /machines`, `POST /machines` | Administrador |
| Lotes | `GET /batches`, `POST /batches` | Operario de Pima |
| Comprobaciones | `GET /transfers`, `GET /transfers/{id}`, `GET /transfers/recipients` | Operario de Pima |

El alta de una empresa no pasa por `/admin-requests`: ese flujo es para pedir administradores adicionales.

## Cómo se aceptan las invitaciones sin correo

Ningún endpoint devuelve el token de una invitación, así que el script lo lee de la tabla `invitations` de
`orgaccess_db` con un `SELECT` mediante `docker compose exec` sobre `postgres`, y después usa el endpoint real
de aceptación. El usuario de base de datos sale de la variable del contenedor, no se imprime, y la sesión se
abre con `default_transaction_read_only=on`. El otro único acceso a la base es un `SELECT` de destinatario y
estado en `deferred_email` (nunca el cuerpo, que contiene el enlace). Además lee, dentro de `notification` y
`organization`, los dominios bloqueados y si SendGrid y Chequea están configurados (sí/no, sin sus valores).

## En vivo: la cuarta empresa y otras invitaciones manuales

El script no cubre lo que invites a mano después. Si ese correo es de un dominio bloqueado, **la invitación no
llegará**. Para abrir el enlace, lee el token (aparece en pantalla: no lo proyectes ni lo compartas):

```bash
docker compose -f compose.yaml -f compose.aws.yaml exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d orgaccess_db -tA' <<'SQL'
SELECT token FROM invitations WHERE email = 'correo.invitado@upc.pe' AND status = 'PENDING';
SQL
```

y abre `<baseUrl>/invitations/<token>`. El correo va en minúsculas. La cuarta empresa también necesita un RUC
real que Chequea.pe acepte.

## Pruebas

```bash
node --test scripts/aws/seed-demo-servidor.test.mjs
```
