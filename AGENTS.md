# Veredicto

Detecta cuándo un agente hace pasar los tests con trampas. Node CommonJS, **cero
dependencias**, producto de pago con código visible (repo **público**).

## Comandos

- `node --test` — toda la batería.
- `VEREDICTO_DEV=1` — salta la licencia. Solo para desarrollar esto.
- `node bin/veredicto.js install` — copia el programa a `~/.veredicto/app` y pone los hooks de
  git, Claude Code y Codex. Los hooks ejecutan **la copia**: tras cambiar `src/`, hay que
  volver a instalar para que el equipo lo note.
- `node bin/veredicto.js doctor` — hace la trampa de verdad y comprueba que la para.
- `node scripts/corpus-git.mjs <repos>` — ruido de las reglas sobre historial real.

## Capas

| Carpeta | Qué hay |
|---|---|
| `src/detectors/` | Una regla por fichero. Puras: sin disco, sin red. Se cargan solas |
| `src/core/` | Qué es un test, máscara de cadenas, lectura de órdenes de shell, git sin bloqueos, exenciones |
| `src/guard/` | Hooks del agente y de git |
| `src/prove/` | Experimentos en copias del repo |
| `src/install/` | Instalar, quitar, `doctor` |
| `src/index.js` | La Action de GitHub / GitLab |

## Normas

- Código, mensajes y documentación del producto, en **inglés**. Este fichero y los commits, en castellano.
- Un falso positivo es peor que un fallo de detección. Regla nueva = caso que salta, caso honesto
  parecido que no salta, pasada por el corpus y sección en `docs/RULES.md` (hay un test que lo exige).
- Dura (`error`) solo si casi nunca es legítimo: para commits.
- **Ningún hook ejecuta tests de nadie.** Solo `prove`, y a petición.
- Los hooks fallan en abierto y lo dicen por stderr.
- Los tests que instalan usan `test/helpers/repo.js`, que aísla HOME y la configuración global.
  Ninguno puede tocar la de quien los lanza.
- `scripts/keys/` es la clave privada de licencias: ni se lee, ni se imprime, ni se sube.
- Nada de rutas, repos privados ni datos de Jonathan en la documentación: es pública.
- El tag `v0` es lo que usan los clientes. Moverlo es publicar: se le pregunta a él.
