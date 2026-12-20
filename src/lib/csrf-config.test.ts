import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  isAllowedCsrfOrigin,
  resolveAllowedCsrfOrigins,
  resolveCsrfRuntimeEnvironment,
} from "@/lib/csrf-config";

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

describe("Seguridad CSRF (src/start.ts y src/lib/csrf-config.ts)", () => {
  test("1. Mantiene createCsrfMiddleware activo sin comodines ni confianza en encabezados manipulables", () => {
    const startSrc = readRepoFile("src/start.ts");
    assert.match(startSrc, /createCsrfMiddleware/);
    assert.match(startSrc, /isAllowedCsrfOrigin/);
    assert.equal(/secFetchSite\s*:/.test(startSrc), false);
    assert.equal(/["'](?:cross-site|same-site)["']/.test(startSrc), false);
    assert.equal(/allowRequestsWithoutOriginCheck:\s*true/.test(startSrc), false);
    assert.equal(startSrc.includes("*"), false);
  });

  test("2. Diferencia correctamente desarrollo, vista previa y producción", () => {
    assert.equal(resolveCsrfRuntimeEnvironment({ NODE_ENV: "production" }), "production");
    assert.equal(
      resolveCsrfRuntimeEnvironment({
        NODE_ENV: "development",
        APP_URL: "https://ais-dev-abc.us-east5.run.app",
      }),
      "preview",
    );
    assert.equal(resolveCsrfRuntimeEnvironment({ NODE_ENV: "development" }), "development");
  });

  test("3. En vista previa detrás de proxy TLS acepta solo orígenes exactos configurados (cero comodines)", () => {
    const previewEnv = {
      NODE_ENV: "development",
      APP_URL: "https://ais-dev-6bwurshvqhi6ow3lvoas63-7854213348.us-east5.run.app",
      NG_ALLOWED_HOSTS: "ais-dev-6bwurshvqhi6ow3lvoas63-7854213348.us-east5.run.app",
    };

    assert.equal(
      isAllowedCsrfOrigin(
        "https://ais-dev-6bwurshvqhi6ow3lvoas63-7854213348.us-east5.run.app",
        "http://127.0.0.1:3000/_serverFn/test",
        previewEnv,
      ),
      true,
    );
    assert.equal(
      isAllowedCsrfOrigin(
        "https://ais-dev-attacker-other.us-east5.run.app",
        "http://127.0.0.1:3000/_serverFn/test",
        previewEnv,
      ),
      false,
    );
    assert.equal(
      isAllowedCsrfOrigin(
        "https://evil.example",
        "http://127.0.0.1:3000/_serverFn/test",
        previewEnv,
      ),
      false,
    );
  });

  test("4. En producción exige HTTPS, soporta APP_PUBLIC_URL y rechaza comodines, HTTP o NG_ALLOWED_HOSTS", () => {
    const prodEnv = {
      NODE_ENV: "production",
      APP_PUBLIC_URL: "https://tienda.pcforever.com.mx",
      PUBLIC_APP_URL: "https://pcforever.com.mx",
      APP_URL: "https://*.run.app",
      NG_ALLOWED_HOSTS: "evil-preview.example.com",
    };

    const prodOrigins = resolveAllowedCsrfOrigins("http://127.0.0.1:8080/_serverFn/test", prodEnv);
    assert.deepEqual(Array.from(prodOrigins).sort(), [
      "https://pcforever.com.mx",
      "https://tienda.pcforever.com.mx",
    ]);

    assert.equal(
      isAllowedCsrfOrigin(
        "https://tienda.pcforever.com.mx",
        "http://127.0.0.1:8080/_serverFn/test",
        prodEnv,
      ),
      true,
    );
    assert.equal(
      isAllowedCsrfOrigin(
        "https://pcforever.com.mx",
        "http://127.0.0.1:8080/_serverFn/test",
        prodEnv,
      ),
      true,
    );
    assert.equal(
      isAllowedCsrfOrigin(
        "http://tienda.pcforever.com.mx",
        "http://127.0.0.1:8080/_serverFn/test",
        prodEnv,
      ),
      false,
    );
    assert.equal(
      isAllowedCsrfOrigin("http://127.0.0.1:8080", "http://127.0.0.1:8080/_serverFn/test", prodEnv),
      false,
    );
    assert.equal(
      isAllowedCsrfOrigin(
        "https://evil-preview.example.com",
        "http://127.0.0.1:8080/_serverFn/test",
        prodEnv,
      ),
      false,
    );
  });
});
