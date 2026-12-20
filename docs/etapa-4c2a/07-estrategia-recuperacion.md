# Estrategia de Recuperación ante Fallos o Ejecución Parcial — PCForeverMX (Etapa 4C.2.A)

> **Principio de seguridad**: Esta estrategia **prohíbe scripts destructivos automáticos (`DROP SCHEMA ... CASCADE`, `DROP DATABASE`, `TRUNCATE`)**. Ninguna base de datos ni tabla debe eliminarse o reiniciarse sin **autorización explícita previa** del propietario.

---

## 1. Clasificación de comportamiento transaccional de las migraciones

1. **Migraciones con bloque atómico explícito (`BEGIN; ... COMMIT;`) — `24`, `25`, `26`**:
   - Si cualquier sentencia o bloque de validación `DO $$` falla (por ejemplo, si falta `site_settings.msi_enabled_months` en la `24`), PostgreSQL revierte **automáticamente toda la migración** sin dejar objetos parciales.
   - Reintentar después de corregir la causa raíz es seguro porque son 100% idempotentes.
2. **Migraciones sin bloque `BEGIN; ... COMMIT;` explícito — `01` a `23`**:
   - En el SQL Editor de Supabase, si un archivo contiene múltiples sentencias DDL/DML separadas por `;` y falla a mitad del archivo, las sentencias anteriores del mismo archivo pueden quedar aplicadas en PostgreSQL mientras el resto no se ejecutó.
   - Si ese archivo vuelve a ejecutarse completo desde el principio, fallará con `relation "..." already exists` o `duplicate key`.

---

## 2. Respaldo previo obligatorio antes de intervenir

- **Antes de aplicar cualquier bloque** en un entorno ya poblado (o entre tramos importantes):
  1. Verificar en Supabase Dashboard → **Database → Backups** que existe punto de restauración o snapshot reciente (en proyectos gratuitos sin PITR, generar exportación lógica `pg_dump --schema-only` / respaldo manual antes de cambios críticos).
  2. Registrar en la bitácora cuál fue el último archivo exitoso y el texto íntegro del error recibido.

---

## 3. Protocolo ante una ejecución parcial o error durante la instalación

### Paso 1: Congelar la ejecución

- No ejecutar la migración siguiente ni volver a correr ciegamente la que falló.

### Paso 2: Diagnóstico en solo lectura

- Ejecutar los Bloques `A`, `B`, `D`, `E` y `L` de `06-verificacion-solo-lectura.sql`.
- Comparar qué objetos del archivo fallido **sí quedaron creados** y a partir de qué línea SQL falló.

### Paso 3: Recuperación quirúrgica no destructiva (según escenario)

| Escenario detectado                                                        | Acción recomendada                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fallo en migración atómica (`24`, `25` o `26`)**                         | Nada quedó aplicado parcialmente. Corregir el requisito faltante (ej. agregar columna `msi_enabled_months` o ejecutar migración previa pendiente) y volver a ejecutar la migración intacta.                                                                                                                                |
| **Fallo a mitad de migración antigua (`01`–`23`)**                         | Identificar la sentencia exacta que falló. Resolver la causa (ej. permiso o dependencia faltante) y ejecutar únicamente las sentencias restantes desde ese punto dentro de un bloque `BEGIN; ... COMMIT;` supervisado.                                                                                                     |
| **Ejecución accidental duplicada de migración no idempotente (`01`–`23`)** | Confirmar con `06-verificacion-solo-lectura.sql` si la migración ya estaba completa antes del reintento. Si falló en el primer `CREATE TABLE` sin alterar nada, simplemente omitirla y pasar a la siguiente. Si duplicó datos (`services` o `products`), inspeccionar con `SELECT` y corregir únicamente con autorización. |
| **Desajuste en tabla de historial de Supabase CLI (`schema_migrations`)**  | Si se usó CLI y una migración ya existe en BD pero no en `schema_migrations`, no re-ejecutar el SQL: usar `supabase migration repair --status applied <version>` tras validar el esquema real con `06-verificacion-solo-lectura.sql`.                                                                                      |

---

## 4. Política estricta para reinicio total de una base de datos nueva

- Si una instalación **completamente nueva (sin clientes, pedidos ni usuarios comerciales)** queda corrupta durante pruebas iniciales y el propietario decide reiniciar desde cero:
  1. **Se requiere autorización explícita del propietario** antes de recrear o limpiar objetos.
  2. Es preferible **crear un proyecto limpio nuevo en Supabase** (o validar que no contiene ningún dato productivo en `auth.users`, `public.orders` ni `public.products`) antes que ejecutar comandos destructivos sobre un proyecto existente.
  3. Queda estrictamente prohibido incluir comandos destructivos automáticos en scripts de despliegue o migración.
