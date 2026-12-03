# Guía de pruebas de los cambios (entorno local)

Sirve para revisar a mano cada cambio de la rama `fix/genealogia-visual` en <http://127.0.0.1:14200>.
Solo para el entorno local aislado: el script se niega a correr contra cualquier otro host.

## Levantar y cargar datos

Desde la raíz del repositorio:

```bash
docker compose -p trazatex-genealogia --env-file demo/.local/demo.env up -d --build web traceability
DEMO_COMPOSE_PROJECT=trazatex-genealogia node scripts/seed-pruebas-cambios.mjs --crear-cuentas
```

- La primera vez en una máquina sin `demo/.local/`, antes: `node scripts/seed-genealogia-demo.mjs --preparar-entorno`.
- El script es idempotente: se puede repetir y solo completa lo que falte. No deshace lo que hayas probado a mano.
- Para empezar de cero: `docker compose -p trazatex-genealogia --env-file demo/.local/demo.env down -v`,
  borrar `demo/.local/cuentas-demo.json` y repetir los pasos (incluido `--preparar-entorno`).
- Tarda unos minutos: respeta el límite de 120 consultas por minuto por usuario y espera la propagación.

## Usuarios

El correo es `<usuario>@upc.pe`. Las contraseñas están en `demo/.local/cuentas-demo.json` (fuera de git).

| Empresa | Administrador | Operario |
|---|---|---|
| Hilandería Pima | carlos.r | brigitte.c |
| Tejeduría Andina | martin.s | diego.t |
| Tintorería Índigo | paola.m | andres.c |
| Confección del Valle | gabriela.f | javier.n |

## Qué probar

Los códigos de lote cambian en cada carga: busca siempre por **nombre**.

| Punto | Escenario | Usuario | Pasos | Resultado esperado |
|---|---|---|---|---|
| 0/1 | Falla pendiente de decisión | carlos.r | Lotes → «Fibra Con Falla» | Panel con «Ver en genealogía», «Reevaluar» y «Descartar» |
| 0/1 | Control con falla | carlos.r | Calidad → control de «Fibra Con Falla» | «Reevaluar», «Ver en genealogía», «Descartar» y enlace a Fallas |
| 0/1 | Menú Fallas | carlos.r | Menú lateral → Fallas → una falla | Existe la entrada propia y cada falla lleva a su control |
| 0/1 | En reevaluación | carlos.r | Fallas → «Fibra Reevaluar» | Decisiones deshabilitadas con el motivo y enlace «Ir a la reevaluación» |
| 0/1 | Posible falla derivada | martin.s | Lotes → «Rama Andina» | «Evaluar» abre el control de ese lote; «Descartar» deshabilitado con motivo |
| 0/1 | Operario | diego.t | Lotes → «Rama Andina» | Ve el estado y por qué no puede actuar |
| 0/1 | Descartado | carlos.r | Lotes → «Rama Descartada» | Estado descartado, sin acciones de decisión |
| 3 | Hermano en otra empresa | martin.s | Genealogía → buscar «Lote Norte» | Aparecen el origen, «Lote Centro», «Lote Norte» y el tercer hijo, que se quedó en Pima: de otra empresa se ve «—» con su código y sin datos privados |
| 3 | Cadena de 4 empresas | gabriela.f | Genealogía → buscar «Tela Teñida» | Cadena completa con los cambios de empresa |
| 5 | Kilos | brigitte.c | Lotes → Registrar lote → flechas del campo de kilos | Mínimo 0,1 y pasos de 0,1 |
| 5 | Texto libre y sugerencias | brigitte.c | Registrar lote → escribir «Fibra de» en material, «Comu» en proveedor | Sugerencia tenue; solo se acepta con Tab |
| 5 | Fechas | carlos.r | Analítica y filtros de Lotes | No se admiten rangos invertidos ni fechas futuras |
| 6 | Actualización en segundo plano | gabriela.f | Genealogía abierta, 30 s; botón «Actualizar» | El bloque seleccionado y el contador no saltan ni parpadean |
| 6 | Derivada en todas las empresas | carlos.r, martin.s, andres.c | Genealogía → buscar, en orden, «Fibra Origen», «Rama Andina» y «Rama Indigo» | Las dos ramas transferidas aparecen como posible falla derivada en las tres vistas |
| 8 | Nombres al dividir | brigitte.c | Lotes → «Fibra QA 1» o «Lote Sur» → Dividir | Cada hijo pide un nombre propio, obligatorio y sin repetir |
| 8 | Hijos con nombre | carlos.r | Genealogía → «Fibra Rumbos» | Se ven «Lote Norte», «Lote Centro» y «Lote Sur», aunque dos ya estén en Andina |
| 9 | Tarjetas de transferencias | carlos.r y martin.s | Transferencias | «De Hilandería Pima a Tejeduría Andina», estado y nombres de lotes; el código solo en el detalle |
| 9 | Búsqueda por código | carlos.r | Copiar un código en el detalle de un lote y buscarlo en la lista | Lo encuentra aunque la tarjeta no muestre el código |
| 10 | Reporte | carlos.r | Analítica → cada pestaña → «Descargar reporte» → Guardar como PDF | Logo, empresa, fecha y el contenido de la página |
| 5 | Material libre | brigitte.c | Registrar un lote con material «Algodón orgánico» → Genealogía | El lote aparece en la etapa «Otro», no como «Prenda» (crea un dato nuevo) |
| 11 | Composición | brigitte.c | Registrar lote → agregar 3 componentes | Flechas de 1 en 1 (1 a 100); reparte solo como ayuda inicial; exige 100 % |

Otros datos cargados: transferencia pendiente («Envio Pend A» y «B», Pima → Andina), rechazada
(«Envio Rech A» y «B», Pima → Índigo), aceptada («Lote Norte» y «Lote Centro»), lotes con composición
de 3 componentes («Mezcla Trio 1», «Mezcla Trio 2», «Mezcla Andina») y por empresa una máquina en uso,
una inactiva (código `-INA`) y una sin uso (código `-LIB`).

## Comprobación automática en el navegador

Con los datos cargados, desde `frontend/` (no guarda nada):

```bash
TRAZATEX_SEED_PRUEBAS=true npx playwright test e2e/cambios-seed.spec.ts --project=browser --no-deps
```
