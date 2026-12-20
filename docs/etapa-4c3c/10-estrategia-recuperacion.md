# Estrategia de Recuperación Segura (No Destructiva) — PCForeverMX (Etapa 4C.3.C)

> **Principio rector:** No se incluyen ni recomiendan scripts destructivos automáticos (`DROP SCHEMA CASCADE`, `TRUNCATE`, resets masivos). Toda recuperación debe ser deliberada, auditable y respaldada antes de cualquier intervención.

## 1. Protección integrada en las 6 migraciones canónicas

1. **Atomicidad por transacción (`BEGIN; ... COMMIT;`):** Si cualquier migración falla en una línea intermedia, PostgreSQL revierte automáticamente toda la transacción dejando el esquema exactamente en el estado del paso anterior completado.
2. **Idempotencia estructural:** Todas las tablas, índices, políticas, funciones, triggers, el bucket `imagenes-productos` y las filas iniciales usan `IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP POLICY/TRIGGER IF EXISTS` y `ON CONFLICT DO NOTHING`. Re-ejecutar una migración ya aplicada no duplica registros ni sobrescribe configuraciones del propietario.
3. **Verificación previa y posterior 100% de solo lectura:** `04-verificacion-previa.sql` detecta antes de empezar si el proyecto Supabase no está limpio; `05-verificacion-posterior.sql` confirma el estado final sin alterar datos.

---

## 2. Escenarios de recuperación controlada

### Escenario A — Error durante la instalación inicial en una base nueva (0 datos de negocio)
1. Detener la secuencia inmediatamente; gracias a `BEGIN ... COMMIT`, el paso que falló ya fue revertido por PostgreSQL.
2. Guardar el mensaje de error exacto del SQL Editor (código SQLSTATE y línea).
3. Ejecutar `04-verificacion-previa.sql` para inspeccionar qué migraciones previas ya quedaron aplicadas.
4. No ejecutar resets destructivos improvisados; corregir la causa raíz (p. ej. versión o extensión faltante) o, si se trata de un proyecto recién creado sin ningún dato real ni usuarios, recrear un proyecto limpio en Supabase tras confirmar que no contiene datos productivos.

### Escenario B — Error o cambio no deseado una vez que existen productos, pedidos o usuarios reales
1. **Respaldo obligatorio previo:** Antes de cualquier corrección, generar un respaldo lógico (`pg_dump` / Supabase Backups / Point-in-Time Recovery según plan del proyecto).
2. **Prohibido ejecutar `DROP TABLE` o `TRUNCATE`:** Toda corrección posterior al arranque operativo debe hacerse mediante una nueva migración incremental hacia adelante (`forward migration`), nunca reescribiendo ni borrando tablas con historial comercial.
3. **Reversión a nivel de aplicación:** Si se detecta un problema en código tras un despliegue, revertir la versión desplegada de la aplicación conservando intacta la base de datos.

### Escenario C — Necesidad de consultar el esquema histórico anterior
- Las 26 migraciones originales y `pcforevermx_schema.sql` permanecen intactas y sin modificar en `docs/archive/` únicamente para consulta documental y auditoría histórica. Nunca deben ejecutarse sobre la base nueva.

---

## 3. Lista de verificación previa a cualquier intervención en producción

- [ ] Confirmar que el proyecto seleccionado en Supabase corresponde al entorno correcto (no mezclar pruebas con producción).
- [ ] Confirmar respaldo reciente descargado o verificado antes de cambios futuros.
- [ ] Verificar los hashes SHA-256 de `03-orden-instalacion.md` antes de pegar o ejecutar cada archivo SQL.
- [ ] Ejecutar `05-verificacion-posterior.sql` al concluir y archivar el resultado de salida.
