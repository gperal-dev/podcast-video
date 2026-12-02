# Auditoría Integral del Proyecto — PodcastForge Studio / Automatizar.ai (Cierre V1.0)

**Fecha:** 2 de diciembre de 2026  
**Alcance:** Auditoría total de código (`backend/`, `frontend/`, `analytics_studio/`, `cli.py`, scripts de arranque), arquitectura y planteamiento, ejecución completa de pruebas (`pytest` + `tsc`/`vite build`), análisis forense de generaciones históricas y recientes (`ytb_j-10`), sondas en vivo sin gasto de API (`http://127.0.0.1:8000`) e inspección visual/UX en navegador.  
**Naturaleza:** Diagnóstico puro (no se ha modificado ningún archivo fuente del proyecto).

---

## 1. Resumen Ejecutivo y Veredicto V1.0

### Veredicto global: ❌ **NO LISTO PARA CERRAR LA VERSIÓN V1.0**

El proyecto ha evolucionado muchísimo desde sus primeras pruebas del 22 de noviembre hasta la arquitectura actual (`ytb_j-10` del 1–2 de diciembre): cuenta con un pipeline ambicioso de 5 fases, un sistema ingenioso de indexación y clasificación visual en 4 etapas (`photo_intelligence.py` + `visual_director.py`), una Bandeja de Revisión WYSIWYG muy completa, generación de subtítulos karaoke ASS + `.srt` para YouTube y mezclas de audio que cumplen con el estándar de loudness (`-13.99` a `-14.80 LUFS`).

Sin embargo, **no es seguro dar por cerrada la V1.0 todavía** porque existen:
1. **Crashes garantizados y fallos de renderizado** (un `AttributeError` seguro en Shorts largos, un `int(H*0.14)` inválido en FFmpeg que rompe todo `pip_overlay` vertical/cuadrado, deadlocks de pipes y procesos FFmpeg huérfanos al cancelar/pausar).
2. **Requisitos clave solicitados para V1.0 que aún no cumplen o están rotos**:
   - **Pausa automática ante errores de API (429 / timeout / JSON inválido / falta de API key):** hoy **NO pausa**; o bien falla el job (`failed` borrando el % de progreso de la fase a `0%`), o bien se traga la excepción silenciosamente degradando la calidad.
   - **Pausa en cualquier momento sin repercusión:** el backend bloquea la pausa en 3 de 5 fases salvo `force`, no mata subprocesos FFmpeg/Whisper, tiene una condición de carrera que lanza **dos hilos simultáneos sobre el mismo job** si se pausa y reanuda rápido, y la UI de Monitor ni siquiera tiene botón de Pausa.
   - **Dos tonos de vídeo bien diferenciados (`Dinámico` vs `Galería de imágenes / PowerPoint`):** no existe ese selector binario limpio; en su lugar hay 5 presets solapados + 6 interruptores + texto libre, y `clean_minimal` sigue inyectando fondos vivos, Ken Burns y tarjetas.
   - **Zoom / escalado de interfaz:** no existe ningún control en la aplicación.
   - **Precisión milimétrica de subtítulos y censura en español:** `normalize_token` destruye la `ñ` (`año` ≡ `ano`, `coño` ≡ `cono`), editar una sola letra en la bandeja de revisión destruye los tiempos palabra-a-palabra reales de Whisper, y el seek `-ss` antes de `-i` en Pasada 2 introduce desfase en MP3/AAC VBR.
   - **Reapertura desde galería a Bandeja de Revisión:** una vez completado un vídeo, no existe forma de enviarlo de vuelta a revisión ni invalidar `render_completed` tras editarlo.
3. **5 vulnerabilidades críticas de ciberseguridad** (lectura arbitraria de `.env` con las claves de API, SSRF + escritura arbitraria de archivos, inyección de saltos de línea en `.env` → RCE vía `FFMPEG_PATH`, lectura/borrado arbitrario vía `CustomImage.filename`).
4. **Cuello de botella grave de rendimiento:** `GET /api/jobs` transfiere **32,92 MB** y tarda **2,3 segundos** en cada sondeo de **2,5 segundos** del frontend; la carpeta `processing/` + `cache/` + `output/` acumula **15,7 GB** sin ninguna política de limpieza; y el último `ytb_j-10` tardó **43,5 minutos solo en Dirección Visual** por un problema de planteamiento en el modo Mixto.

### Valoración por pilares

| Pilar | Nota | Estado | Resumen |
|---|---:|---|---|
| **Funcionalidad core (Podcast + Audio)** | 7,0 / 10 | ⚠️ | Flujos principales sólidos, pero falta tono PowerPoint real, reapertura desde galería y hay crashes puntuales. |
| **Precisión IA (Imágenes + Subtítulos)** | 6,0 / 10 | ⚠️ | Planteamiento brillante en carpeta propia, pero sabotaje propio en Mixto (`0.42` media en stock) y pérdida de timings al editar subtítulos. |
| **Estabilidad, Pausa y Renderizado** | 4,5 / 10 | ❌ | Crashes en `pip_overlay`, truncamientos históricos en MP4, pausa insegura y sin pausa ante errores 429/API. |
| **UX / Diseño y Accesibilidad** | 6,0 / 10 | ⚠️ | Estética editorial limpia sin aspecto IA, pero sin zoom UI, jerga técnica visible, solapamientos a 1024px y modal bloqueado si falla la imagen. |
| **Ciberseguridad** | 3,5 / 10 | ❌ | 5 fallos críticos de Path Traversal / SSRF / `.env` injection + CSRF en localhost. |
| **Rendimiento y Escalabilidad** | 4,5 / 10 | ❌ | Polling de 32,9 MB cada 2,5 s, 15,7 GB en disco, I/O síncrono bloqueando el loop `async`, O(K·N²) en audios de >3 h. |

### Resultados de comprobaciones automáticas y sondas en vivo

| Comprobación | Resultado observado | Matiz / Observación clave |
|---|---|---|
| `.\.venv\Scripts\python.exe -m pytest -v` | ✅ **132 / 132 PASSED** en `186,74s` | ⚠️ **Contaminación real**: `Settings(base_dir=tmp_path)` ignora `base_dir` en sus rutas por defecto (`config.py:122-128`), creando **73 jobs falsos `ep.mp3`** en `processing/` y `analytics_studio/` y modificando `profiles/test_prof`. |
| `cd frontend && npm run build` (`tsc --noEmit && vite build`) | ✅ **0 errores TS**, build en `1,45s` | Bundle JS único de **`668,96 kB`** (sin *code splitting* por rutas/modales). |
| Sonda HTTP en vivo `GET /api/jobs` | ⚠️ **200 OK en `2300,4 ms` (`32,92 MB`)** | Para 115 jobs; el frontend lo pide **cada 2,5 s**. |
| Sonda HTTP `GET /api/system/status` | ✅ **200 OK en `144,0 ms`** | `ffmpeg_ok=True`, `libass_ok=True`, `selected_encoder=h264_qsv`, `whisper_device=cpu`, sin fugas de claves. |
| Sonda HTTP `GET /api/settings` | ⚠️ **200 OK en `48,3 ms`** | Claves enmascaradas correctamente, **pero** `.env` activo tiene `openrouter_model_fast = "google/gemini-2.5-flash"` (modelo **404 descatalogado en OpenRouter**). |
| Medición FFmpeg `loudnorm` en MP4 reales | ✅ **-13,99 a -14,80 LUFS** (`tp -1,35` a `-2,05`) | Cumple estándar YouTube/broadcast en cuerpo, pero hay bugs en intro/outro/BGM sin normalizar. |
| Uso real de disco | ⚠️ **~15,7 GB totales** | `cache/`: `6,37 GB` · `processing/`: `6,06 GB` (115 jobs) · `output/`: `3,07 GB` · `input/`: `0,23 GB`. |

---

## 2. Matriz Completa de Cumplimiento V1.0 (Checklist de Requisitos)

| # | Requisito V1.0 | Veredicto | Evidencia principal | Prioridad |
|---|---|---|---|---|
| 1 | Reutilizar podcast (Shorts, Medios, Largos) | ⚠️ Parcial | Pipeline completo con Pasada 1/2, diarización y Juez Ciego, pero crash `keep_silence_padding_ms` (`pipeline.py:2970`) y escala rota en `_is_focus_mismatch` (`editorial_engine.py:2810`). | **P0** |
| 2 | Crear contenido a partir de un audio | ⚠️ Parcial | Funciona end-to-end y sin lenguaje de podcast, pero salta Pasada 2 Whisper en >5 min (`pipeline.py:3311`) y `content_hook` es inalcanzable en Piloto Automático (`pipeline.py:2252`). | **P1** |
| 3 | IA elige imágenes (Stock / Carpeta / Mixto) con alta precisión | ⚠️ Parcial | Gran arquitectura 4 fases, pero Mixto cayó a **0,42** en stock (`005207`) por contradicción con el verificador + bug de cupo en shortlist (`photo_intelligence.py:735`) + caché `stock_fetcher` por 2 palabras (`stock_fetcher.py:176`) + acepta rechazados (`stock_fetcher.py:912`). | **P1** |
| 4 | Precisión milimétrica en subtítulos | ❌ No cumple | Cuantización ASS limpia, pero drift por `-ss` antes de `-i` (`transcriber.py:844`), edición manual destruye tiempos reales por palabra (`subtitle_engine.py:307`), y `burn-subtitles` ignora timings y hooks (`routes_media.py:433`). | **P1** |
| 5 | Pausar generación en cualquier momento sin repercusión | ❌ No cumple | Bloquea 3 fases sin `force`, no mata FFmpeg/Whisper, riesgo de **doble hilo simultáneo** (`pipeline.py:739`), pérdida de progreso intra-fase, `JobCancelledError` tragado en 15+ `except Exception`, y falta botón Pausar en Monitor. | **P0** |
| 6 | Pausa limpia y aviso exacto ante error API (429 / timeout / JSON / API key) | ❌ No cumple | En fallo directo pone `status="failed"` y resetea fase a `0%` (`pipeline.py:4165`); en Fase 2 y 4 los `except Exception` silenciosos **se tragan 401/429/timeouts** sin pausar ni avisar. | **P0** |
| 7 | Renderizar el vídeo sin fallos de ningún tipo | ❌ No cumple | `int(H*0.14)` rompe todo `pip_overlay` 9:16 y 1:1 (`video_renderer.py:1053`), deadlock de pipes stdout/stderr (`L183`), timeout fijo de 480s en largos, y 2 truncamientos recientes detectados en `output/` (`44,9s` y `818,0s`). | **P0** |
| 8 | Enviar vídeos correctamente a Bandeja de Revisión | ⚠️ Parcial | Flujo `pause_for_review` → `awaiting_review` funciona, **pero** vídeos ya completados no pueden reenviarse a revisión y editar un clip ya renderizado no invalida `render_completed`. | **P1** |
| 9 | Dos tonos distintos: Dinámico vs Galería de imágenes (PowerPoint) | ❌ No cumple | No existe ese selector binario; `clean_minimal` sigue usando `framed_backdrop`, `zoompan` Ken Burns obligatorio y tarjetas; el prompt prohíbe ritmo PowerPoint. | **P1** |
| 10 | Cambiar subtítulos, vídeos e imágenes manualmente + lista + subir carpeta | ⚠️ Parcial | Subir carpeta, lista y reemplazo por vídeo/imagen funcionan; falta editar **todos** los subtítulos del vídeo en una lista global (solo por escena) y desbloquear `autoAssignReviewPool` en UI. `"Lista de imágenes"` quedó bloqueado cargando en la prueba en vivo. | **P1** |
| 11 | Editar imágenes (IA + dibujo manual) | ⚠️ Parcial | Máscaras IA + flechas + trazos vectoriales funcionan muy bien; **bugs graves**: `routes_jobs.py:1363` ignora rotación EXIF/HEIC, texto multilínea se corta abajo (`image_edit.py:678`), falta zoom/recorte y modal queda **atrapado con X deshabilitada** si falla carga de imagen (`ImageEditorModal.tsx:565` — confirmado en vivo). | **P0** |
| 12 | Generar imágenes con IA | ⚠️ Parcial | Generación en perfil y por escena funcionan; falta historial Undo al generar en escena (`routes_jobs.py:1223`), falta backoff 429, y `generate_preview_image` fuerza estilo documental (`image_gen.py:174`). | **P1** |
| 13 | Música de fondo | ⚠️ Parcial | Ducking y fade funcionan, **pero** sin `loudnorm` en la pista musical (diferencias de hasta ~19 dB), fallo de descarga silencioso sin aviso, doble descarga en Fases 4–5 y licencia CC BY 4.0 marcada erróneamente como Dominio Público (`music_library.py:234`). | **P1** |
| 14 | Modos Piloto Automático vs Parar para revisar | ⚠️ Parcial | 4 flags solapados (`auto_mode`, `execution_mode`, `render_policy`, `pause_before_render`); dos desplegables contradictorios en `ProjectWorkspaceView` y bug en `confirm_topic_selection` (`pipeline.py:1682`). | **P1** |
| 15 | Origen de imágenes (Stock, Carpeta, Mixto, Manual) | ⚠️ Parcial | Opciones presentes, pero bug de `my_folder` filtrándose a stock en anécdotas (`visual_director.py:1985`), `mixed` con carpeta vacía cae a rojo manual (`L1734`), y `manual` no recalcula `pro_editing` tras rellenar escenas. | **P1** |
| 16 | Banco de imágenes (permanente + pool de revisión) | ⚠️ Parcial | Dos bancos bien diseñados, pero sin edición de `priority`/`display_mode` tras subir en perfil (`ProjectWorkspaceView.tsx:1895`), sin visor ampliado en pool y fuga de aislamiento entre perfiles en `_resolve_allowed_image_path`. | **P1** |
| 17 | Diseño pulido anti-IA entendible por cualquier edad | ⚠️ Parcial | Estética editorial cálida y limpia (`0` errores consola), **pero** expone mucha jerga (`dynaudnorm`, `LUFS`, `CUDA`, `int8`, `VLM`, `Biblia Visual`), mezcla emojis con iconos en Revisión, rompe contraste pastel en modo claro y solapa barras flotantes a 1024–1440px. | **P1** |
| 18 | Diseño para aumentar/reducir tamaño de interfaz (Zoom UI) | ❌ No cumple | **No existe ningún control de zoom o tamaño de texto**. En anchos reducidos (~714px) desaparece el botón de tema y CPU; a 1024px se desborda la Bandeja de Revisión. | **P1** |
| 19 | Buen feedback, proceso y porcentajes entendibles | ⚠️ Parcial | Barra y detalle por fase existen, **pero** los % saltan hacia atrás en Fases 1/2/3/4/5, el fallo resetea la fase a `0%` generando incoherencias (confirmado en vivo: `23%` global con las 5 fases a `0%`), `StageVisualizer` ignora estado `paused`, y `Ajustes` queda en blanco si aborta la petición. | **P1** |
| 20 | Gancho o cortinilla de inicio | ⚠️ Parcial | Funciona en ambos modos, **pero** recortes TTS sin fade out al pasar `max_sec`, `content_hook` sin `loudnorm`, capítulos desincronizados al editar en revisión, y `introPresOverride` muerto en UI (`ProjectWorkspaceView.tsx:157`). | **P1** |
| 21 | Vertical (9:16), Horizontal (16:9) y Cuadrado (1:1) | ❌ No cumple | 16:9 es estable, pero **9:16 y 1:1 rompen FFmpeg en `pip_overlay`**, los banners CTA pisan los subtítulos en los 3 formatos, el callout pisa `split_dual` en 9:16 y `1:1` tiene desajustes en cortinillas/labels. | **P0** |
| 22 | Censurar palabras (subtítulos y audio) | ❌ No cumple | Evita problema Scunthorpe, **pero** colapsa `ñ→n` (`año`→`ano`), no soporta pitido/silencio sin salto ni `****`, revierte a uncensored si llena un span (`audio_editor.py:656`), clics en segmentos de 40–79ms y omite correcciones de Fase 4. | **P0** |
| 23 | Ciberseguridad | ❌ No cumple | **5 vulnerabilidades críticas**: traversal `.env` en `routes_media.py:141`, SSRF + escritura arbitraria en `stock_fetcher.py:695`, inyección `.env` → RCE en `config.py:240`, traversal en `CustomImage.filename` y `get_font_file`. | **P0** |
| 24 | Rendimiento, memoria y disco | ❌ No cumple | Polling de **32,9 MB / 2,3s**, lectura cuadrática de 5,5 GB al borrar carpeta de pool, bloqueo del event loop `async`, 43,5 min en dirección visual (`005207`), `15,7 GB` acumulados sin limpieza. | **P1** |
| 25 | Resiliencia APIs de terceros + Contabilidad costes | ⚠️ Parcial | CostTracker en OpenRouter funciona bastante bien, pero `tts_engine` / llamadas JSON truncadas pierden coste, `live_metrics["llm_fallbacks"]` siempre marca `0`, y `Gastos y rendimiento` mostró `0,0000 €` / `"Actualizando..."` atascado en vivo. | **P2** |
| 26 | Persistencia, concurrencia y recuperación ante reinicio | ⚠️ Parcial | `atomic_write_text` + `recover_orphaned_jobs` existen (115/115 jobs validan), pero hay condiciones de carrera en `job.json`, `profile.json` sin escritura atómica, `StockFetcher._index` pisa caché entre hilos y falta limpieza de disco. | **P1** |
| 27 | Satélites (`cli.py`, `analytics_studio`, arranque, deps) | ⚠️ Parcial | `requirements.txt` omite `edge-tts` y `piper-tts` (rompe instalaciones limpias), `cli.py resume --approve` olvida `render_policy`, `analytics_studio` contaminado con 73 tests `ep.mp3` y muestra `clips=1/0`. | **P2** |
| 28 | Deuda técnica y limpieza de tests | ⚠️ Parcial | 132 tests pasan, pero **5.351 líneas muertas** en 4 páginas viejas de frontend + `Settings(base_dir)` sin aislar ensucia datos reales en cada `pytest`. | **P2** |

---

## 3. Evolución Histórica y Análisis Forense de las Últimas Generaciones (`ytb_j-10`)

### 3.1 Evolución del sistema (22 de noviembre → 2 de diciembre)

Revisando los 113 informes de `analytics_studio/data/index.json` (40 ejecuciones reales de usuario + **73 registros contaminados por `pytest` con nombre `ep`**) y los 115 jobs en `processing/`:

1. **Etapa 1 (22–26 nov · `prueba` a `prueba 9`, `podcast_repurposing`):**
   - Primeros episodios de 33 min a 2,1 h (`prueba 7`, `prueba 8`, `prueba 9`). Costes entre `$0,023` y `$0,378`. En `prueba 9` los MP4 verticales (`1080x1920`) y horizontales (`1920x1080`) muestran buena sincronía A/V (`Δ = -0,035s` a `-0,057s`) y `loudnorm` de `-14,80 LUFS`.
2. **Etapa 2 (28 nov · lanzamiento de `content_creation`):**
   - Pruebas cortas (`Episodio 1` `66s`, `Prueba 2` `89s`) y largas (`Crear_Video_V_1_0` y `1_1`). Aquí aparece un fallo claro de contabilidad en `analytics_studio`: `clips=1/0` porque `exporter.py` no contempla cuotas de `content_creation`.
3. **Etapa 3 (30 nov – 2 dic · `ytb_j-10`, 13 ejecuciones sobre audio de `872,7s` / 14,5 min):**
   - Evolución de perfil desde `my_folder` puro (`historia_de_aviaci_n`, `prueba_video_avi_n`, `prueba_generar_video_v1_0`) hasta **modo `mixed` + edición Pro** (`video_pro_v1_0` y `video_pro_v1_2`, con `documentary_cinematic` y `dynamic_retention`).

### 3.2 Tabla comparativa de las generaciones `ytb_j-10`

| Job ID | Estado | Perfil / Modo | Estilo / Subtítulos | Duración por fases (T / Ed / Aud / Vis / Ren) | Llamadas / Coste | Escenas (Carpeta / Stock / Arch) | Verificación (Ver / Warn / Fail · Media) |
|---|---|---|---|---|---|---|---|
| `20261130_132734_d7376f` | `completed` | `my_folder` | `None` / Subs ON | `0,4s / 40,5s / 67,5s / 332,7s / 1435,3s` (23,9m render) | 26 / `$0,0785` | 68 (`68 / 0 / 0`) | Sin verifier |
| `20261130_150101_28ff91` | `completed` | `my_folder` | `None` / Subs ON | `0s / 48,6s / 83,0s / 122,6s / 6017,8s` (**100,3m render**) | 28 / `$0,1118` | 68 (`68 / 0 / 0`) | Sin verifier |
| `20261130_220646_1bee06` | `completed` | `mixed` | `dynamic_retention` / OFF | `0s / 24,4s / 100,8s / 305,5s / 1174,6s` (19,6m render) | 66 / `$0,2126` | 141 (`130 / 5 / 6`) | `pending: 141` (no verificó) |
| `20261201_122125_84a678` | `failed` | `mixed` | `documentary_cinematic` / OFF | `0,1s / 57,9s / 97,7s / 493,9s / 1161,0s` | 113 / `$0,2580` | 126 (`78 / 48 / 0`) | `102 / 16 / 8` · **0,78** (Carpeta `0,84`, Stock `0,67`) |
| `20261201_191226_5bc5ea` | `cancelled` | `mixed` | `documentary_cinematic` / OFF | `0,1s / 55,9s / 93,5s / 528,5s / —` | 143 / `$0,1702` | 127 (`67 / 60 / 0`) | `90 / 0 / 37` · **0,68** |
| `20261201_204505_68b11e` | `failed` | `mixed` | `—` / OFF | Falló en `audio_edit` (`75s`) | `$0,0021` | — | Error: `"FFmpeg falló renderizando audio limpio: "` (vacío) |
| `20261201_222810_ac6618` | `cancelled` | `mixed` | `documentary_cinematic` / OFF | `0,3s / 26,9s / 83,1s / 521,1s / —` | 72 / `$0,1915` | 128 (`123 / 5 / 0`) | `76 / 16 / 36` · **0,66** |
| `20261201_235751_1db144` | `cancelled` | `mixed` | `documentary_cinematic` / OFF | `0s / 48,3s / 98,7s / 1191,8s / —` (19,9m visual) | 77 / `$0,1735` | 118 (`104 / 14 / 0`) | `85 / 21 / 12` · **0,82** (Carpeta `0,84`, Stock `0,60`) |
| `20261202_005207_2b7f2a` | `awaiting_review` | `mixed` | `documentary_cinematic` / OFF | `0,1s / 53,3s / 146,8s / 2610,7s / —` (**43,5m visual**) | **184** / `$0,2651` | 119 (`65 / 54 / 0`) | `56 / 35 / 28` · **0,64** (Carpeta `0,81`, **Stock `0,42`**) |

*(Nota: `20261130_163858_942157` alcanzó `$0,9605` en solo 232s antes de cancelarse, señal de reintentos o llamadas de imagen/visión caras sin freno de coste por job).*

### 3.3 Diagnóstico de las mejoras y regresiones observadas en `ytb_j-10`

**Lo que SÍ mejoró claramente:**
- **Salto cualitativo de la selección en carpeta propia:** En `005207`, las fotos de `C:\Users\gpera\Downloads\J10\...` obtuvieron **0,81 de media** (y `0,84` en `122125` y `1db144`), con aciertos muy precisos como `CACHEMIRA 1.jpg` (0,98) para el conflicto India-Pakistán, `F-16 4.jfif` (0,98), `J 10 24.jpg` (0,85) y `J-7 1.jpg` (1,00).
- **Reducción de repeticiones en carpeta:** Pasó de repetir hasta 5 veces `SALA DISEÑO.png` (en `1bee06` y `1db144`) a un máximo de 4 repeticiones sobre 119 planos en `005207` (`110` archivos únicos).
- **Subtítulos `.ass` limpios en Pasada 2:** Los `403` subtítulos de `005207` tienen **0 solapamientos**, **0 duraciones negativas/cero** y **0 líneas > 48 caracteres**.
- **Composición y pacing más variados:** En `005207` ya hay mezcla de `pacing_tier` (`slow: 61`, `medium: 39`, `fast: 19`), transiciones (`dissolve: 61`, `fade: 39`, `cut: 19`), `composition_layout` (`fullscreen: 102`, `framed_backdrop: 17`) y 8 `end_callout`.

**Fallos graves y regresiones detectadas en `ytb_j-10`:**
1. **Contradicción arquitectónica en Modo Mixto (por qué `stock_video` cayó a `0,42` y hubo 28 fallos en `005207`):**
   - El sistema Mixto fue diseñado intencionadamente para pedir **B-roll atmosférico neutro** cuando no hay foto exacta en la carpeta (`"soft blue dark studio mist gradient"`, `"minimalist dark shadows light beam abstract"`, `"rain drops dark glass night blur bokeh"`). De hecho, `29` planos tenían badge `Ambiente neutro (modo Mixto)` y `25` `Ambiente neutro (autocorregido)`.
   - **El error de planteamiento:** `visual_verifier.py` evalúa esos vídeos abstractos comparándolos literalmente contra la frase hablada (*"equipa a 3.000 millones de dólares"*, *"La economía china..."*), poniéndoles notas de **`0,1` a `0,3` (`failed`)**. Y en `005207`, intentó autocorregir **25 planos** rebuscando de nuevo en Pexels consultas abstractas y volviendo a suspenderlos. Eso disparó las llamadas LLM a **184** y dejó `28` escenas en rojo/fallidas que no son fallos reales si el objetivo era ambiente neutro.
2. **Por qué la Dirección Visual tardó 43,5 minutos (`2.610,7 s`) en `005207`:**
   - Desglose exacto de `events.jsonl` de `005207`:
     - `my_folder_classifier`: **10 llamadas** sumaron **1.075,0 s (17,9 min)** porque cada llamada enviaba ~**25.200 tokens de entrada** (un promedio de ~252k tokens totales) a `deepseek/deepseek-v3.2` generando ~3.100 tokens de salida cada una.
     - `visual_briefs_script`: **7 llamadas** = **401,5 s (6,7 min)** (`deepseek/deepseek-v3.2`).
     - `photo_catalog_vision`: **15 llamadas** = **248,6 s (4,1 min)**.
     - `fast` (VLM stock/Pexels): **112 llamadas** = **221,1 s (3,7 min)**.
     - `screen_verifier`: **21 llamadas** = **148,3 s (2,5 min)**.
   - Además, `google/gemini-2.5-flash` (configurado en `.env` como `OPENROUTER_MODEL_FAST`) dio **HTTP 404** porque ya no está disponible en OpenRouter, añadiendo latencia de fallback.
3. **Vídeos corruptos o truncados presentes en `output/` (`ffprobe` real):**
   - `output/2026-11-30_ytb_j_10/j_10_la_verdad_detras_del_rumor_del_rafale_derribado.mp4`: vídeo dura **`44,93s`** mientras el audio dura **`820,57s`** (**`Δ = -775,64s`**, 13 minutos en negro/congelado!).
   - `output/2026-12-01_ytb_j_10/el_j_10_mito_o_realidad_del_caza_chino_que_derribo_un_ra.mp4` (`job_20261201_122125_84a678`): el job detectó el truncamiento (`818,0s` vs `820,6s`) y falló, **pero dejó el archivo defectuoso de `448,4 MB` dentro de `output/`** (y con un bitrate anómalo casi 3× superior al de `2026-11-30` por el grano `noise` + re-encode).
4. **Bugs menores en la última generación `005207`:**
   - `end_callout_label` extrajo claves absurdas en 4 de 8 callouts: `'A-1990': '1990'`, `'EN-1930': '1930'`, `'EN-1996': '1996'`, `'j10': '200 kilómetros'`.
   - `display_mode` es `'fullscreen_zoom'` en **119 / 119** planos; y `folderimg_007_a7a8ed` aparece como alternativa #1 en **36 / 119** escenas (sesgo de fallback).
   - `job_20261201_204505_68b11e` falló en `audio_edit` con el mensaje truncado `"FFmpeg falló renderizando audio limpio: "` sin mostrar el stderr real de FFmpeg.

---

## 4. Revisión de Bugs, Fallos Lógicos y Errores de Planteamiento

### 4.1 Críticos (Crashes, corrupción de datos y bloqueos totales)

1. **Crash `AttributeError` en Shorts que superan ventana máxima (`backend/core/pipeline.py:2970`)**
   - `_finish_clip_phase3` llama a `profile.audio.keep_silence_padding_ms`, pero `AudioEditConfig` (`backend/models/profile.py:87-109`) define `keep_silence_sec` (no `keep_silence_padding_ms`). Confirmado en sonda: `hasattr(AudioEditConfig(), 'keep_silence_padding_ms') == False`.
2. **Crash garantizado de FFmpeg en `pip_overlay` para `9:16` y `1:1` (`backend/core/video_renderer.py:1052-1053`)**
   - Usa `y_pos = "int(H*0.14)"` cuando `width <= height`. FFmpeg `libavutil/eval` **no tiene función `int()`** (verificado en sonda real: `rc=4294967274`, `Unknown function in 'int(H*0.14)'`). Todo plano `pip_overlay` vertical o cuadrado falla.
3. **Deadlock de pipes y procesos FFmpeg zombis al cancelar (`backend/core/video_renderer.py:183-227, 2603, 2636`)**
   - Abre `stdout=PIPE` y `stderr=PIPE` y lee solo `stdout` hasta que termina; en Windows (buffer 4 KB), si FFmpeg emite >4 KB a `stderr`, se bloquea hasta expirar el timeout.
   - Si `progress_cb` lanza `JobCancelledError`, el subproceso `proc_p` no se mata (`proc_p.kill()` ausente). Además `L2603` y `L2636` hacen `except Exception:`, **capturando `JobCancelledError`** y reiniciando el renderizado de todos los planos en secuencial tras pulsar Cancelar/Pausar.
4. **`JobCancelledError(RuntimeError)` tragado en más de 15 bloques (`backend/core/pipeline.py:335`)**
   - Como hereda de `RuntimeError` (`Exception`), es capturado y silenciado por `editorial_engine.py` (10 bloques), `subtitle_engine.py:627`, `visual_director.py` (6 bloques), `photo_intelligence.py:428`, `visual_verifier.py` y `video_renderer.py`. Al pausar o cancelar, el sistema sigue gastando dinero de API o guardando resultados corruptos.
5. **Condición de carrera de doble hilo simultáneo en Pausa + Reanudación (`backend/core/pipeline.py:739-751`)**
   - `start_job_async` espera solo `3.0s` (`join(timeout=3.0)`) al hilo antiguo. Si FFmpeg o Whisper siguen bloqueados tras 3 s, lanza **un segundo hilo paralelo sobre el mismo `job_id`** escribiendo simultáneamente en `clean.wav`, `subs.ass`, `job.json` y el MP4. Además `_run_heartbeat_loop` (`L1909`) sobrescribe `status="paused"` de vuelta a `"running"` en disco.
6. **Corrupción de orientación EXIF/HEIC al editar imagen en Revisión (`backend/api/routes_jobs.py:1363`)**
   - `edit_shot_image` usa `Image.open(src)` crudo en lugar de `open_image_normalized(src)`. Las fotos verticales de móvil con tag EXIF se abren giradas 90°/180° mientras el usuario pintó la máscara o flechas sobre la imagen derecha en el navegador; las fotos HEIC fallan si `pillow_heif` no estaba registrado. Mismo bug en `video_renderer.py:278, 2209` y `image_utils.py:104-111` (que guarda los bytes sin trasponer EXIF).
7. **Destrucción de la `ñ` española en censura y emparejamiento (`backend/core/audio_editor.py:17-23`)**
   - `normalize_token` aplica NFKD y elimina todas las marcas combinantes, convirtiendo `ñ` → `n` antes de la regex `[a-z0-9ñ]+`. Verificado en vivo: `normalize_token("año") == normalize_token("ano") == "ano"`, y `normalize_token("coño") == "cono"`. Mismo defecto en `transcriber.py:127, 160` y `editorial_engine.py:322`.
8. **Modal de Edición de Imágenes atrapado si falla la vista previa (`frontend/src/components/ImageEditorModal.tsx:565, 604-612`)**
   - `<img>` no tiene manejador `onError`. Si la imagen no carga, `loaded` queda `false` para siempre, manteniendo un spinner infinito y el botón de cerrar `X` con `disabled={true}` (**reproducido en vivo** durante la inspección del navegador sobre `shot_02`).

### 4.2 Altos (Errores lógicos y funcionales severos)

9. **Reproducción en Review / edición de subtítulos destruye tiempos palabra-a-palabra (`backend/core/subtitle_engine.py:307-314` y `backend/api/routes_media.py:433`)**
   - Al editar cualquier palabra en Revisión, `generate_ass_from_edited_lines` reparte la duración total de la frase de forma **uniforme** entre todas las palabras (verificado en sonda: `"A"` y `"EXTRAORDINARIAMENTE"` reciben exactamente `1,00s` cada una en un tramo de `2,00s`).
   - Y `POST /api/media/burn-subtitles` comprueba `if clip_obj.subtitle_lines:` (siempre verdadero tras Fase 4) en vez de `if clip_obj.subtitles_edited:`, destruyendo los tiempos reales de Whisper aunque no se haya editado nada, y sin pasar `skip_before_sec` del visual hook.
10. **Desincronización por seek `-ss` antes de `-i` en Pasada 2 (`backend/core/transcriber.py:844-849`, `audio_analyzer.py:149-157`)**
    - Usar `-ss` de entrada en MP3/AAC VBR tiene margen de error de 20–200 ms, pero luego se suma `extract_start` linealmente (`L750`), desfasando los subtítulos frente a `audio_editor.py:829` que sí usa `atrim` tras decodificar.
11. **Contradicción de estilo en `9:16` `full_content` tras editar subtítulos (`backend/core/pipeline.py:1301` vs `3923`)**
    - En Fase 4 evalúa `is_short = clip_type.startswith("short") or aspect_ratio == "9:16"`. En `update_review_edits` omite `aspect_ratio == "9:16"`, reduciendo de golpe el tamaño de fuente de `68px` a `52px` y subiendo de 3 a 7 palabras/línea.
12. **Colisión de CTA y callouts sobre subtítulos y `split_dual` (`video_renderer.py:363, 422, 732, 921` vs `subtitle_engine.py:73-79`)**
    - El banner CTA inferior (`0.72*H` en 9:16, `0.76*H` en 16:9/1:1) se solapa directamente con la zona ASS de subtítulos en los 3 formatos. En `9:16`, el callout final (`0.14*H`), `split_dual` (`0.13*H`) y el banner de contexto (`0.12*H`) se pisan en la parte superior.
13. **Loop de shortlist sin contador rompe selección de carpeta (`backend/core/photo_intelligence.py:735-746`)**
    - El comentario dice `# Add up to 4 safe general B-roll photos`, pero no incrementa ningún contador y llena todos los 160 huecos por orden de escaneo, dejando fuera las fotos mejor puntuadas en `ranked_global`.
14. **Stock Fetcher descarga el candidato rechazado por la VLM y secuestra caché (`backend/core/stock_fetcher.py:176, 884-912`)**
    - En el último intento de consulta, si la VLM rechaza todas las opciones (`selected=0`), `L912` cae en `chosen = picked or cands[0]`, descargando justo el vídeo rechazado. Además `_find_cached_asset` da hit con solo 2 palabras en común (ej. `"dark cinematic forest"` = `"dark cinematic city"`) sin verificar con VLM.
15. **Falsas fugas y bloqueos entre modos de imagen (`backend/core/visual_director.py:1734, 1918-2020`, `pipeline.py:3787`)**
    - `mixed` con carpeta vacía llama a `build_manual_storyboard` (100% rojo manual en vez de stock ambiente).
    - `my_folder` puro descarga stock cuando `_is_out_of_context_anecdote_photo` descarta una foto tras la asignación.
    - `manual` ejecuta `plan_pro_storyboard_enhancements` y genera fondo vivo (`~$0,039`) sobre huecos vacíos y no lo recalcula al rellenar imágenes en Revisión.
16. **Errores de UI críticos en Revisión, Monitor y Ajustes (`frontend/src/`)**
    - `ProjectWorkspaceView.tsx:829`: genera `?v=12345?download=1` (doble `?`, rompe descarga tras quemar subtítulos).
    - `ProjectWorkspaceView.tsx:245, 255`: la pestaña Vídeos filtra por `job_id` en lugar de `profile_id` (desaparecen vídeos si se limpia `processing/`) y no refresca cuando un job pasa a `completed`.
    - `ProjectWorkspaceView.tsx:309-328`: dos desplegables contradictorios para Piloto Automático vs Revisión donde uno pisa silenciosamente al otro.
    - `ProjectAdvancedConfig.tsx`: envía valores fuera de los límites Pydantic de `profile.py` (`crossfade_ms` `0..120` vs `5..60`; `transition_sec` `0.1..1.0` vs `0..0.6`; `intro_curtain` `1..12` vs `1.2..8.0`) causando errores **HTTP 422**.
    - `MonitorPage.tsx:62, 1020`: en `generalMode`, pulsar trabajos en `En ejecución` / `En cola` / `Requieren tu decisión` no cambia la vista al inspector; además faltan `try/catch` en botones de cancelar/reanudar (`L376, 386, 1074`).
    - `SettingsPage.tsx`: si `GET /api/settings` aborta o falla (observado en vivo en navegación rápida), todas las pestañas de Ajustes se quedan **totalmente en blanco** sin botón de reintentar ni aviso.

### 4.3 Medios (Degradación silenciosa y desajustes)

17. **`confirm_topic_selection` olvida actualizar `job.render_policy` (`pipeline.py:1682-1686`)**: el usuario elige renderizar directo, pero `pause_for_review` sigue activo y vuelve a frenar en Fase 4.
18. **`_is_focus_mismatch` compara escalas incompatibles (`editorial_engine.py:2810`)**: `user_focus_score` normalizado a `40..98` se compara con `< 5`, resultando siempre `False`.
19. **Caché de visión invalidada en cada episodio (`photo_intelligence.py:181-193`)**: mete `topic` y `nouns` del episodio en la clave hash de cada foto de la carpeta, forzando re-indexado Vision LLM en cada nuevo vídeo.
20. **Texto fijo multilínea recortado en el borde inferior (`image_edit.py:678-680`)** y ausencia de historial Undo en `upload_shot_image`, `assign_shot_asset` y `generate_shot_ai_image`.
21. **Timeout fijo de 480s en FFmpeg (`video_renderer.py:2863, 3100, 3222, 3307`)** y falta de `-rc vbr` junto a `-cq 22` en `h264_nvenc` (`L63`).
22. **Fuga de `MediaRecorder` / micrófono si el usuario sale grabando un gancho (`ReviewInboxPage.tsx:1244-1289`)** y colisión de barras flotantes inferiores en `ReviewInboxPage` a `1024px–1440px`.

---

## 5. Auditoría Requisito por Requisito (Evaluación Técnica y de Planteamiento)

### 5.1 Reutilizar podcast vs Crear contenido a partir de un audio
- **Planteamiento:** Bien separado mediante `project_type` (`podcast_repurposing` vs `content_creation`) en `profile.py:326` y `pipeline.py:555`. En `content_creation` se omiten cortinillas de podcast, cuotas de Shorts/Medios/Largos y referencias a "podcast/episodio/Spotify" en metadatos (`editorial_engine.py:5882`).
- **Huecos encontrados:**
  - En `podcast_repurposing`, `pipeline.py:2970` crashea (`keep_silence_padding_ms`) si un Short supera ligeramente el máximo; y `propose_clip_from_block` (`editorial_engine.py:5750`) usa bloques fijos de 300s cuando los podcasts de >3 h usan bloques de 420–600s.
  - En `content_creation`, los audios de >5 min saltan la Pasada 2 de Whisper (`pipeline.py:3311, 3394`) heredando timestamps de Pasada 1 (`base`, `beam_size=1`); además `content_hook` no puede activarse desde la creación del job en Piloto Automático (`pipeline.py:2252`).

### 5.2 Selección de imágenes IA (Stock, Carpeta, Mixto, Manual) — Planteamiento y precisión
- **Valoración del planteamiento:** La arquitectura en 4 capas para carpeta propia (`contact sheets 3×3` → `briefs sin sesgo viendo solo el guion` → `shortlist en 2 niveles + clasificador` → `asignación con rotación de variantes y reserva futura`) es **muy ingeniosa y bien pensada**. Los datos reales de `ytb_j-10` lo confirman: `0,81–0,84` de precisión media en carpeta propia.
- **Por qué falla la precisión en los casos borde y en Mixto:**
  1. **Contradicción Mixto vs Verificador (`0,42` en `005207`):** El directorio visual pide consultas abstractas neutras para huecos sin foto, pero `visual_verifier.py` sigue evaluando el clip resultante contra el texto literal del guion, marcando como erróneos 28 planos y forzando 25 re-búsquedas inútiles. El verificador en modo `ambient_only` debe evaluar *coherencia tonal/estética y ausencia de artefactos/marcas de agua/personas fuera de época*, no coincidencia literal con la frase.
  2. **Bugs de selección:** El bucle sin límite de 4 en `photo_intelligence.py:735`; códigos técnicos falsos positivos (`100m`, `50km`, `20s`, `2da`) que penalizan buenas fotos con `-14/-26` puntos (`L86, 574`); dependencia léxica exacta en el shortlist cuando el podcast es en español y los nombres de archivo/carpeta en inglés; `stock_fetcher.py:912` descargando `cands[0]` cuando la VLM los ha rechazado todos; Pixabay sin filtro vertical en `9:16` (`L447`); caché de Pexels coincidiendo con solo 2 tokens genéricos sin VLM (`L176`).
  3. **Modo Manual:** Genera diseño Pro sobre huecos vacíos antes de tener las fotos y no lo recalcula tras rellenar en Revisión.

### 5.3 Precisión milimétrica de subtítulos
- **Qué está bien:** Cuantización entera a centisegundos (`_to_cs`/`_from_cs`, `subtitle_engine.py:31`) que garantiza 0 solapamientos en `.ass` (verificado en los 403 líneas de `005207`), cálculo de zonas seguras y corrector contextual en lote (`proofread_words_with_context`).
- **Qué rompe la precisión milimétrica:**
  1. `-ss` antes de `-i` al recortar segmentos para Pasada 2 (`transcriber.py:844`) mete desfase variable (20–200 ms) en MP3/AAC VBR.
  2. `TimeMapper.map_words` (`audio_editor.py:223`) puede duplicar palabras en bordes de crossfade si el crossfade supera 50 ms.
  3. Editar cualquier subtítulo en Bandeja de Revisión (`subtitle_engine.py:307`) o usar "Quemar subtítulos" en galería (`routes_media.py:433`) **tira los tiempos reales de Whisper** y aplica reparto uniforme idéntico por palabra.
  4. En `content_creation > 5 min` se pierde la precisión de Pasada 2 (`medium`).
  5. `_patch_missing_word_gaps` (`transcriber.py:624`) puede meter todas las palabras de una frase larga dentro de un hueco parcial, duplicando palabras y desfasando tiempos.

### 5.4 Pausa en cualquier momento + Manejo de errores de API (429 / Timeout / JSON / API Key)
- **Brecha crítica respecto a la expectativa V1.0:**
  - **Errores de API:** El usuario espera que ante un `429` (límite de tasa), timeout, JSON malformado o falta de API key, la app **pause el job limpiamente y muestre el error exacto**. Hoy:
    - En `openrouter_client.py`: falta de key o `401` lanzan `RuntimeError` genérico; `429`/timeout/JSON solo reintentan **1 vez** (`stop_after_attempt(2)` con 1–4s, insuficiente para ventanas 429) y tras agotar fallbacks lanzan `RuntimeError` → `pipeline.py:4165` marca el job como **`failed`** y resetea la fase a **`0,0%`**.
    - En `editorial_engine.py`, `visual_director.py`, `photo_intelligence.py`, `visual_verifier.py` y `subtitle_engine.py`, múltiples `except Exception:` **se tragan silenciosamente el error 401/429/timeout**, haciendo que el Juez Ciego suspenda clips injustamente (`score=40`) o que fases enteras degraden sin avisar al usuario.
    - `stock_fetcher.py` y `archive_fetcher.py` devuelven `[]` silenciosamente ante `429`/timeout/401 sin registro alguno.
    - `tts_engine.py` crea su cliente OpenAI **sin timeout**.
  - **Pausa en cualquier momento:**
    - `_is_phase_risky_to_pause` rechaza pausar en `transcription`, `audio_edit` y `rendering` sin `force`.
    - No se guardan checkpoints dentro de Fase 1, Fase 2 ni por plano dentro de Fase 4 (solo al final de los clips).
    - No se cancelan subprocesos FFmpeg ni llamadas bloqueantes; `MonitorPage.tsx` no tiene botón de Pausa; y reanudar rápido tras pausar puede lanzar **2 hilos a la vez** sobre el mismo `job_id`.
    - Pausar y reanudar al día siguiente parte los vídeos en dos carpetas de `output/YYYY-MM-DD_*` (`pipeline.py:3964`).

### 5.5 Renderizado de vídeo sin fallos
- En `16:9` estándar el motor funciona bien cuando no hay interrupciones ni `pip_overlay` y las duraciones son razonables (`<10 min`), pero existen fallos estructurales graves:
  - Crash FFmpeg en `pip_overlay` (`9:16` / `1:1`) por `int(H*0.14)`.
  - Deadlock en `_run_ffmpeg_with_fallback` si `stderr` supera 4 KB en Windows.
  - Timeout fijo de `480s` insuficiente para vídeos largos en CPU o con `noise` + `split_dual` + `ass`.
  - Truncamientos reales observados en `output/` (`44,93s` en un vídeo del 30-nov y `818,03s` con archivo huérfano de `448 MB` el 1-dic).
  - Contención de GPU (`turbo` abre hasta 6 FFmpeg paralelos, saturando sesiones NVENC/QSV) y fallo en `job_20261201_204505_68b11e` sin capturar mensaje de stderr de FFmpeg.
  - Desfase potencial de `outro` (`acrossfade` acorta hasta 0,5s en `duck_podcast_bg`; `-c copy` en intro acepta hasta `0,45s` de diferencia).

### 5.6 Bandeja de Revisión (Envío, edición manual, lista y carpeta)
- **Puntos fuertes:** Buena organización en 3 vistas (`Completar en lote`, `Por vídeo`, `Lista de imágenes`), reproductor prerenderizado WYSIWYG por escena con pausa automática en faltantes, arrastrar y soltar desde el banco, alternativas sugeridas Top-2 y subida de vídeo o imagen por escena.
- **Puntos por resolver para V1:**
  1. No permite enviar un vídeo ya renderizado (`completed`) de vuelta a Bandeja de Revisión.
  2. Editar escenas/subtítulos en un clip ya renderizado no marca `render_completed = False`, por lo que al re-renderizar se salta el clip.
  3. No existe editor global de todos los subtítulos del vídeo (solo los que solapan la escena seleccionada, y cambiar de vídeo descarta cambios sin avisar).
  4. `autoAssignReviewPool` existe en backend/cliente pero nunca se invoca desde un botón en la UI.
  5. En la inspección en vivo, `"Lista de imágenes"` quedó bloqueado en `"Analizando escenas y agrupando imágenes necesarias..."` con botones deshabilitados, y `119` tarjetas simultáneas en el DOM vuelven pesada la vista `"Por vídeo"`.

### 5.7 Dos tonos de vídeo: Dinámico vs Galería de imágenes (PowerPoint)
- **Situación actual:** **No cumple el planteamiento pedido**. Existen 5 `ProEditingStyle` + 6 toggles independientes + `visual_tone` libre. Ninguna combinación produce una "Galería de imágenes / PowerPoint" limpia pura:
  - `clean_minimal` mantiene `framed_ratio_cap: 0.10`, fuerza `framed_backdrop` en fotos de distinta proporción si `enable_living_backgrounds=True`, inserta `title_card`/`quote_card`, y `video_renderer.py:1074` aplica `zoompan` Ken Burns a **todas** las imágenes estáticas sin modo estático/suave.
- **Recomendación de diseño V1:** Simplificar a un selector principal de **2 tonos claros**:
  - **Modo Galería / Presentación:** corte limpio o disolución suave, imagen encuadrada limpia (sin fondos vivos ni callouts ni split-dual), ritmo acompasado a frases/párrafos y movimiento nulo o mínimo opcional.
  - **Modo Dinámico (actual `ytb_j-10` Pro):** cortes rápidos por intención narrativa, fondos vivos, composiciones dobles, callouts de datos al final de frase y transiciones contextuales.

### 5.8 Edición de imágenes (IA + dibujo) y Generación de imágenes
- **Edición (`image_edit.py` + `ImageEditorModal.tsx`):**
  - El motor de máscaras (`_fill_enclosed`), flechas evitando zonas salientes y `_blend_back` con igualación de color está muy bien logrado.
  - Fallos bloqueantes: bug de rotación EXIF/HEIC (`routes_jobs.py:1363`), modal bloqueado sin poder cerrar si falla la carga de `<img>` (`ImageEditorModal.tsx:565` — confirmado en vivo), recorte del texto fijo multilínea (`image_edit.py:678`), desalineación en panorámicas por `_nearest_ratio` + crop, y falta de herramientas básicas de **Recortar (crop)**, **Rotar** y **Zoom/Pan** dentro del editor.
- **Generación (`image_gen.py`):**
  - Funciona en banco de proyecto y por escena, pero no registra historial Undo en la escena (`routes_jobs.py:1223`), no tiene backoff para `429`, la lista de fallback omite `gemini-2.5-flash-image`, y `generate_preview_image` impone estética `"cinematic documentary photography"` aunque el usuario pida otra cosa.

### 5.9 Música de fondo
- `audio_editor.py:864` implementa correctamente loop infinito, trim, fade-in/out y `sidechaincompress` para auto-ducking.
- **Faltan 4 puntos clave:** (1) normalizar el volumen de la pista musical (`loudnorm`) antes de aplicar `volume=XdB` para que todas las pistas suenen homogéneas; (2) avisar o pausar si falla la descarga/lectura en vez de omitir música en silencio; (3) no repetir descargas en Fases 4 y 5 solo para metadatos de licencia; (4) corregir la etiqueta de licencia de pistas **CC BY 4.0** (no son Dominio Público; requieren atribución) y evitar corte brusco de música entre gancho/cortinilla y cuerpo. Además falta el deslizador de volumen en la subida individual (`ProjectWorkspaceView.tsx`).

### 5.10 Piloto Automático vs Parar para revisar
- Hay 4 variables haciendo lo mismo (`auto_mode`, `execution_mode`, `render_policy`, `pause_before_render`) con prioridad confusa.
- En `ProjectWorkspaceView.tsx:1543-1593` se muestran dos selectores simultáneos que se contradicen visualmente (`¿Cuándo renderizar?` vs `Modo de flujo`).
- `confirm_topic_selection` (`pipeline.py:1682`) ignora `render_policy` y `approve_and_resume` (`L1381`) no valida escenas rojas ni ganchos incompletos.

### 5.11 Banco de imágenes
- El proyecto tiene dos bancos separados: `profile.custom_images` (permanente del proyecto) y `_review_pool` (carpeta jerárquica por perfil en Revisión).
- Faltan: editar `priority` y `display_mode` de imágenes ya subidas en `ProjectWorkspaceView.tsx:1895`, inspección ampliada/etiquetas en `_review_pool`, botón de re-autoasignación en UI, y corregir la fuga de rutas entre perfiles en `_resolve_allowed_image_path` / `get_linked_local_image`.

### 5.12 Diseño anti-IA pulido, comprensible para cualquier edad (código + prueba en navegador)
- **Base visual sólida:** La paleta editorial cálida (papel crema en claro / carbón en oscuro con acento terracota) logra un aspecto serio, limpio y alejado de la estética genérica "neón IA", con `0` errores de consola.
- **Problemas detectados en la auditoría visual en vivo:**
  1. **Jerga técnica por toda la interfaz:** parámetros como `(dynaudnorm)`, `(LUFS / crossfade)`, `Whisper`, `int8 / float16 / float32`, `CUDA`, `h264_qsv`, `OpenRouter`, `CC0 1.0`, `VLM`, `Biblia Visual`, `Juez Editorial`, `Latido hace Ns` y `Reanudar desde checkpoint` resultan incomprensibles para un usuario no técnico o mayor.
  2. **Inconsistencias visuales en Revisión y Dashboard:** `ReviewInboxPage` mezcla emojis de colores (`🎬 🌊 📺 ✨ 🖼️ 📊`) con iconos lineales Lucide; tiene etiquetas pastel (`✓ Verificado`, `GANCHO DETECTADO`) de bajo contraste sobre fondo claro; las miniaturas geométricas del Dashboard deslumbran en modo oscuro; y el botón `ENTRA` debería ser `Abrir` / `Entrar`.
  3. **Solapamientos y recortes:** A `1440×900` la barra flotante inferior de Revisión ya pisa la columna `Banco de imágenes`; a `1024×768` la vista `"Por vídeo"` desborda horizontalmente y las tarjetas recortan textos (`0:00-\n0:06`, `Plano\nlento`, input `Dato literal` saliéndose de la tarjeta); en el modal de Configuración del proyecto, al hacer scroll se corta la barra de pestañas; y los textos `1. Transc...`, `2. Análisi...` se truncan en Monitor.
  4. **Accesibilidad:** Tarjetas clickables sin soporte de teclado, botones visibles solo en hover (invisibles en táctil), modales sin `<dialog>` nativo ni trampa de foco, y pantalla de `Ajustes del sistema` completamente en blanco si falla una petición.

### 5.13 Zoom / escalado de interfaz
- **Inexistente.** No hay selector `Pequeño / Normal / Grande` ni zoom (`85% – 150%`).
- **Nota técnica importante de implementación:** cuando se añada en V1, debe implementarse escalando `font-size` raíz (`rem`) y variables de espaciado — **nunca** mediante CSS `zoom` ni `transform: scale()`, porque romperían las coordenadas del pincel en `ImageEditorModal` (`getBoundingClientRect()` vs `clientX/Y`) y los límites del viewport. También debe corregirse la pérdida de controles a anchos menores (`~714px` donde desaparece el interruptor Claro/Oscuro).

### 5.14 Feedback, proceso y porcentajes
- Aunque las 5 fases muestran barra y tiempo, la fiabilidad de los números falla:
  - Retrocesos del `%` en Fase 1 (`100%→95%`), Fase 2 (hilos paralelos sin lock), Fase 3 (`99%→1%`), Fase 4 (`5%→0%`) y Fase 5 (`68%→10%`).
  - Barras congeladas al `0%` durante minutos en Fase 3 (`content_creation > 5 min`) y Fase 4 (`my_folder` / `manual`).
  - Al fallar, `pipeline.py:4167` resetea la fase activa a `0%` (en la prueba en vivo, `ep` mostró **`23%` global con las 5 fases en `0%`**).
  - `StageVisualizer.tsx` no contempla `status === "paused"` (sigue diciendo en presente *"Escuchando y transcribiendo..."*).
  - La vista general de Monitor oculta trabajos `paused` o `failed`: si falla el único job en marcha, la pantalla dice *"No hay episodios procesándose ahora mismo"*.
  - En `Gastos y rendimiento`, la gráfica diaria quedó en `"Actualizando..."` con `0,0000 €` en la sesión en vivo.

### 5.15 Gancho o cortinilla de inicio
- Soporta cortinilla en `podcast_repurposing` y `content_hook` en `content_creation` (con voz grabada, subida o TTS y fondo estándar o imagen propia).
- **Fallos:** cortes bruscos sin `afade` si el TTS excede `max_sec`; audio del `content_hook` sin normalizar a `-14 LUFS`; capítulos de YouTube sin recalcular al activar/editar cortinilla en Revisión; imposibilidad de activar `content_hook` en creación de proyecto automático; `visual_hook_end_sec` borra subtítulos iniciales aunque `subtitles_enabled=False`; `introPresOverride` muerto en `ProjectWorkspaceView.tsx:157`.

### 5.16 Formatos Vertical (9:16), Horizontal (16:9) y Cuadrado (1:1)
- Resoluciones correctas (`1080×1920`, `1920×1080`, `1080×1080`), **pero**:
  - `pip_overlay` falla en FFmpeg para `9:16` y `1:1` (`int(H*0.14)`).
  - El banner CTA inferior colisiona con los subtítulos en los 3 formatos.
  - En `9:16`, el callout de datos pisa la tarjeta superior de `split_dual` y el banner de contexto.
  - En `1:1`, `split_dual` trata `1:1` como apaisado (2 tiras verticales estrechas con letra de 20px), el callout usa letra diminuta (16px/28px), la cortinilla de entrada desborda verticalmente si tiene ≥5 líneas y la de salida puede recortar la píldora CTA inferior.
  - El ajuste `content_aspect_mode` en la creación de proyecto está enterrado dentro de la pestaña `Subtítulos` de `Personalizar`, oculto para el usuario medio.

### 5.17 Censura de palabras (subtítulos y audio)
- **Aciertos:** Evita falsos positivos por subcadena (`"culo"` no corta `"calculo"`), soporta frases multipalabra y ajusta márgenes contra palabras vecinas.
- **Defectos graves:**
  1. Colapsa `ñ` en `n` (`año` ≡ `ano`, `coño` ≡ `cono`).
  2. Solo **recorta** el audio (salto de edición); no ofrece modo silencio/pitido (`mute`/`bleep`) ni reemplazo visual tipo `****` en subtítulo si el usuario lo prefiere.
  3. Tokens con guion (`"joder-tío"`) no casan ni con `"joder"` ni con `"joder tío"`.
  4. Si todas las palabras de un tramo están censuradas, `audio_editor.py:656` revierte el tramo y lo deja **íntegro sin censurar**.
  5. Segmentos supervivientes de 40–79 ms quedan sin `afade` y producen clics audibles.
  6. El corrector ortográfico de Fase 4 corre después de la censura (`pipeline.py:3892`), pudiendo reintroducir palabras prohibidas.

---

## 6. Auditoría de Ciberseguridad

> Aunque la app corre por defecto en `127.0.0.1`, expone utilidades de servidor de archivos, descarga remota y configuración de binarios. Además, si el usuario cambia `HOST=0.0.0.0` (algo ya previsto en `.env.example` e `INICIAR_APP.bat`), la aplicación queda expuesta sin autenticación a toda la red local.

### Vulnerabilidades Críticas

1. **Lectura arbitraria de archivos (incluyendo `.env` y claves API) por Path Traversal (`backend/api/routes_media.py:141-152`)**
   - `stream_processing_file` comprueba `target.is_relative_to(root)`, **pero nunca valida `root.is_relative_to(settings.processing_dir.resolve())`**. Un `job_id` con traversal o ruta absoluta permite leer `.env` (`OPENROUTER_API_KEY`, `PEXELS_API_KEY`, `PIXABAY_API_KEY`) o cualquier archivo del equipo.
2. **SSRF + Escritura arbitraria de archivos en descarga de candidatos (`backend/api/routes_jobs.py:1130-1164`, `stock_fetcher.py:695-696`, `archive_fetcher.py:323-326`)**
   - `AssignShotRequest.stock_candidate` acepta cualquier `url`, `asset_id` y `ext` desde el cliente:
     - Descarga `url` con `follow_redirects=True` sin lista blanca de dominios ni bloqueo de IPs privadas/loopback/metadata (`SSRF`).
     - Construye `cache_dir / f"{aid}{ext}"` sin sanitizar `..` / `/` ni comprobar `is_relative_to(cache_dir)`, permitiendo sobrescribir archivos arbitrarios en disco.
3. **Inyección de directivas en `.env` → Ejecución remota de código (`RCE`) (`backend/api/routes_system.py:461-503`, `backend/config.py:240-261`)**
   - `update_env_key` escribe `f"{key}={new_value}"` sin rechazar saltos de línea `\r`/`\n`. Inyectar `\nFFMPEG_PATH=C:\ruta\maliciosa.exe` y llamar a `/api/system/status` ejecuta ese binario en `diagnostics.py:88`.
4. **Lectura y borrado arbitrario de archivos mediante `CustomImage.filename` (`backend/api/routes_profiles.py:170, 341, 373, 391`, `profile_store.py:169`, `routes_media.py:175`)**
   - `PUT /api/profiles/{id}` acepta cualquier string en `filename` / `cover_image` sin validar traversal. `delete_profile_image`, `delete_profile_cover` y `resolve_custom_image_path` no verifican `is_relative_to`, permitiendo borrar archivos del sistema o leerlos vía `/api/media/shot-preview/...`.
5. **Traversal por query param y creación de carpetas en petición `GET` (`backend/api/routes_profiles.py:416-426`, `profile_store.py:40`)**
   - `GET /api/fonts/file/{filename}?profile_id=...` pasa `profile_id` sin validar a `profile_fonts_dir()`, que ejecuta `mkdir(parents=True)` en una petición `GET` y valida contra esa carpeta ya escapada. Misma ausencia de `is_relative_to` en `ProfileStore.profile_dir` y `JobManager.job_dir`.

### Vulnerabilidades Altas y Medias

6. **Acceso irrestricto al disco y CSRF en `localhost` (`backend/main.py:49`, `routes_system.py:530`, `routes_jobs.py:2004`, `routes_media.py:259`):**
   - `create-folder`, `link-folder` y `photos_folder_path` permiten navegar o leer imágenes de todo `C:\` sin restricción de raíz autorizada; `watch_processed_folder` mueve archivos fuera de workspace.
   - Sin autenticación ni verificación de `Origin` / token CSRF: todas las rutas `POST` con `multipart/form-data` (subir jobs, imágenes, música, fuentes) son **peticiones CORS simples** ejecutables desde cualquier web maliciosa abierta en el mismo navegador que use el usuario.
7. **Subida de archivos sin límites de tamaño ni validación real de formato (`routes_jobs.py`, `routes_profiles.py`, `image_utils.py:126`):**
   - Cero límites de tamaño (`await file.read()` carga vídeos completos en RAM). Audio, vídeo y fuentes solo comprueban extensión. En `normalize_uploaded_image`, si PIL rechaza una imagen por `DecompressionBombError`, el `except Exception` pasa esos bytes sin validar directamente a FFmpeg.
8. **Exposición secundaria de secretos y supply chain:**
   - `diagnostics.py:299`: la clave de Pixabay viaja en query string (`?key=...`); si `httpx` lanza excepción con la URL completa, `str(exc)[:120]` puede filtrarla en la respuesta de `/api/system/doctor`. Además `GET /api/system/doctor?test_apis=true` modifica `.env` en una petición `GET`.
   - `analytics_studio/static/index.html:8`: carga `Chart.js` desde CDN externo sin atributo `integrity` (SRI), y `app.js:189, 776` interpola dos campos en `innerHTML` sin `esc()`.
   - `routes_media.py:123, 151`: `Content-Disposition` no sanea comillas ni CRLF en nombres de archivo.

---

## 7. Auditoría de Rendimiento, Memoria y Disco

### Hallazgos medidos en vivo y en código

1. **Sondeo masivo cada 2,5 segundos (`GET /api/jobs`):**
   - En el entorno real (`115` jobs = `55,25 MB` en disco, mayor archivo `7,2 MB`), la petición medida en vivo tardó **`2.300,4 ms`** y devolvió **`32,92 MB`** de JSON (incluyendo `precision_words`, `mapped_words`, `logs` y storyboards enteros de todos los trabajos históricos).
   - `App.tsx:98-105` repite esta llamada cada **`2,5 segundos`**, saturando disco/CPU en Python (validación Pydantic de 115 árboles completos), ancho de banda IPC y provocando re-renders completos de la UI raíz (incluida `ReviewInboxPage` de 4.204 líneas) aunque nada haya cambiado.
2. **Lectura cuadrática de 5,5 GB al eliminar carpetas del pool (`backend/api/routes_jobs.py:2138-2145`):**
   - `remove_review_pool_folder` llama a `_is_path_used_in_any_job()` → `jm.list_jobs()` **dentro de un bucle por cada imagen de la carpeta**. Borrar una carpeta de 100 fotos lee ~**5,5 GB** de JSON del disco de forma síncrona.
3. **Bloqueo del Event Loop `async` (congela toda la web y los SSE):**
   - `upload_review_pool_images` (`routes_jobs.py:1870`) ejecuta normalización de imágenes **y llamadas OpenRouter Vision LLM (30–120s)** directamente en `async def`.
   - `upload_content_hook_audio` (`L2553`), `create_and_start_job` (`L243`), `create_batch_jobs` (`L440`), `upload_shot_image` (`L974`, además cargando vídeos `.mp4` enteros en RAM), `edit_shot_image` (`L1339`), `burn-subtitles` (`routes_media.py:364`) y `PUT /api/settings` (`routes_system.py:492`, que re-ejecuta búsqueda `rglob` de WinGet FFmpeg 17 veces por guardado) bloquean hilos o el event loop.
   - `pick_folder` (`routes_system.py:510`) instancia `tkinter.Tk()` en un hilo trabajador en lugar del hilo principal (propenso a cuelgues/crashes en Windows).
4. **Crecimiento descontrolado de disco (`15,7 GB` acumulados):**
   - `cache/stock/`: `6,37 GB` (`508` MP4, `328` JPG) · `processing/`: `6,06 GB` (`4,84 GB` en `.wav` + `1,04 GB` en `.mp3` + imágenes editadas/previews) · `output/`: `3,07 GB`.
   - No existe `DELETE /api/jobs/{job_id}`, ni cuota/LRU en caché de stock, ni limpieza de `clean.wav` / previews temporales / intentos fallidos o cancelados.
5. **Lentitud en Dirección Visual y Renderizado (`ytb_j-10`):**
   - En `005207`, `my_folder_classifier` envió ~25.200 tokens de entrada × 10 lotes = `17,9 min` de espera LLM; y el `.env` con `google/gemini-2.5-flash` (404) añade fallos previos en llamadas `fast`.
   - El renderizado realiza **3–4 re-encodes completos** (plano individual → `xfade` → máster con `ass` + filtro software `noise=alls=4` en cada frame → posible concat de intro). En `150101` llegó a **100,3 minutos** para un vídeo de 14,5 minutos. Además `turbo` lanza hasta 6 FFmpeg simultáneos saturando hardware QSV/NVENC.
6. **Picos de RAM y cuellos de CPU en podcasts largos (3–12 h):**
   - `audio_analyzer.py:268` y `diarizer.py:19` cargan el audio completo descomprimido en RAM (`~1,4 GB` para 6h, `~2,8 GB` para 12h) mientras Whisper sigue residente en `_MODEL_CACHE` hasta el final de Fase 3 (`pipeline.py:3416`).
   - `diarizer.py:170-225` ejecuta un bucle Python $O(K \cdot N^2)$ para calcular siluetas sobre matriz de similitud (cientos de millones de iteraciones en podcasts de 6h, congelando Fase 1 al 95%).
7. **Rendimiento Frontend:**
   - Bundle único de **`668,96 kB`** sin `React.lazy`; `ReviewInboxPage.tsx` (4.204 líneas) renderiza 119 tarjetas de escena + 134 del banco sin virtualización (causando lentitud perceptible en DOM); `MonitorPage.tsx` re-renderiza las 1.162 líneas cada 1 segundo por `nowMs`.

---

## 8. Deuda Técnica, Persistencia, Tests y Herramientas Satélite

### 8.1 Código muerto y duplicado (~5.600+ líneas sobrantes)
- **4 páginas completas nunca importadas en `App.tsx` (5.351 líneas muertas):**
  - `frontend/src/pages/ProfilesPage.tsx` (2.726 líneas)
  - `frontend/src/pages/NewProductionPage.tsx` (1.168 líneas — además fuga `URL.createObjectURL`)
  - `frontend/src/pages/JobsMonitorPage.tsx` (892 líneas)
  - `frontend/src/pages/GalleryPage.tsx` (565 líneas)
- **Otros restos:** `CardPattern` copiado íntegro en `DashboardPage.tsx:56-133`; bloque `{false && ...}` de 218 líneas en `MonitorPage.tsx:606-823`; funciones muertas en `video_renderer.py` (`_rounded_photo_card`, `_render_framed_backdrop_overlay_png`, `_render_split_dual_frame_png`) y `visual_director.py` (`_audit_my_folder_assignments`); directorio huérfano `profiles/ejemplo_podcast/` sin `profile.json`.

### 8.2 Condiciones de carrera en persistencia
- **`job.json`:** `JobManager` usa `_save_lock` en la escritura, pero no bloquea las transacciones `load_job → proceso lento (hasta 120s) → _save_job`, permitiendo sobrescribir ediciones de usuario hechas en paralelo. `routes_media.py` lee `job.json` directamente sin `read_text_with_retry`.
- **`profile.json`, `watcher_seen.json`, `manifest.json` y `StockFetcher._index`:** se escriben sin lock ni `atomic_write_text` (múltiples `ProfileStore` y `StockFetcher` simultáneos pueden perder entradas de caché o configuración).
- **`get_llm()` (`pipeline.py:1974`):** inicialización perezosa sin lock entre hilos de `ThreadPoolExecutor`, provocando creación simultánea de clientes y escritura concurrente no atómica de `_openrouter_pricing.json`.

### 8.3 Aislamiento de Tests, Dependencias y Satélites
- **Tests ensuciando datos reales:** En `tests/`, los tests que usan `Settings(base_dir=tmp_path)` (`test_analytics_studio.py`, `test_atomic_fs.py`, etc.) no recalculan `processing_dir`/`profiles_dir` (que tienen defaults absolutos en `config.py:122-128`). Como resultado, cada `pytest` añade falsos jobs `ep.mp3` a `processing/` y `analytics_studio/` (73 de 113 reportes son basura de tests) y altera `profiles/test_prof/profile.json`.
- **Instalación limpia rota (`requirements.txt` vs `pyproject.toml`):** `requirements.txt` (usado por `INICIAR_APP.bat` y `start.sh`) **no incluye `edge-tts` ni `piper-tts`**; `pyproject.toml` no incluye `pillow-heif`.
- **`INICIAR_APP.bat` / `start.sh` / `.env.example`:** Los scripts de arranque no recompilan `frontend/dist` si ya existe aunque cambie el código; `.env.example` sigue recomendando `google/gemini-2.5-flash` (404 en OpenRouter) y omite las variables de presupuesto/concurrencia.
- **`cli.py`:** `cli.py resume --approve` (`L264`) solo cambia `auto_mode = True` y olvida `render_policy = "autopilot"`, por lo que los proyectos con `pause_for_review` vuelven a pararse; además faltan todos los flags de `content_creation`, música y modos de imagen.
- **`analytics_studio`:** `app.js:195` tiene un ID de job antiguo hardcodeado, `exporter.py:958` muestra `1/0` clips en `content_creation`, y `server.py:123` sirve `source_audio_path` sin comprobar límites de carpeta.

---

## 9. Hoja de Ruta Priorizada para Cerrar V1.0

### Fase P0 — Bloqueantes de Estabilidad, Seguridad y Requisitos Rotos (Imprescindible antes de V1)
1. **Pausar ante errores de API (429 / Timeout / JSON / API Key) y proteger cancelación:**
   - Hacer que `JobCancelledError` herede de `BaseException` (o crear `ApiPauseError(BaseException)`), prohibir `except Exception` silenciosos en `editorial_engine`, `visual_director`, `photo_intelligence`, `visual_verifier`, `subtitle_engine` y `video_renderer`.
   - En `openrouter_client.py` (y `tts_engine` con timeout obligatorio, `stock_fetcher`, `archive_fetcher`), ante `401`/clave vacía/cuota `402`/agotamiento de `429` (con backoff mayor) o timeout persistente, lanzar `ApiPauseError` para que `pipeline.py` ponga el job en **`paused`**, **conserve el % de la fase actual**, guarde `pause_reason` / `error_message` exacto y lo muestre destacado en Monitor y Dashboard.
2. **Corregir crashes de runtime y FFmpeg:**
   - `pipeline.py:2970`: sustituir `keep_silence_padding_ms` por `int(round(profile.audio.keep_silence_sec * 1000))`.
   - `video_renderer.py:1053`: cambiar `"int(H*0.14)"` por `str(int(height * 0.14))` (o `trunc(H*0.14)`).
   - `video_renderer.py:183-227`: drenar `stderr` en hilo/archivo para eliminar deadlocks, matar el proceso FFmpeg (`proc.kill()`) al cancelar/pausar, escalar timeout FFmpeg proporcionalmente a `body_dur`, y añadir `-rc vbr` en NVENC.
   - Corregir colisiones de CTA vs subtítulos en `9:16`, `16:9` y `1:1`, y callouts vs `split_dual` en `9:16`.
3. **Corregir Pausa/Reanudación segura y botón en UI:**
   - Impedir lanzar un segundo hilo si el anterior sigue vivo tras `join` (esperar muerte real de subproceso FFmpeg registrado por `job_id`), impedir que `_run_heartbeat_loop` pise `status="paused"`, añadir botón **Pausar** en `MonitorPage.tsx` y manejar estado `paused` en `StageVisualizer.tsx`.
4. **Arreglar Editor de Imágenes y Censura en Español:**
   - `routes_jobs.py:1363` + `image_utils.py:104`: usar `open_image_normalized` y hornear rotación EXIF al guardar subidas.
   - `ImageEditorModal.tsx:565`: añadir `onError` a `<img>` y nunca deshabilitar la `X` de cierre.
   - `image_edit.py:678`: corregir clamping vertical multilínea.
   - `audio_editor.py:17` (y `transcriber`/`editorial`): preservar `ñ/Ñ` antes de quitar tildes NFKD; corregir el revert de tramo 100% censurado (`L656`) y añadir fade en segmentos de 40–79ms (plus opción `mute`/`bleep` + `****` en subtítulo).
5. **Cerrar las 5 brechas críticas de Ciberseguridad:**
   - Validar `is_relative_to` en `stream_processing_file`, `CustomImage.filename`, `ProfileStore`, `JobManager` y `get_font_file` (sin `mkdir` en GET).
   - En `assign_shot_asset`, no confiar en `url`/`asset_id`/`ext` del cliente (resolver candidato en servidor o validar host allowlist + sanitizar nombre).
   - Rechazar `\r`/`\n` en `update_env_key` y no permitir cambiar `FFMPEG_PATH`/`HOST` por HTTP, o validar ruta; añadir comprobación de `Origin` contra CSRF y límites de tamaño en subidas.

### Fase P1 — Cierre Funcional Completo de V1.0
6. **Implementar los 2 Tonos de Vídeo limpios (`Dinámico` vs `Galería de imágenes`):**
   - Reemplazar la confusión actual por un selector claro de 2 modos: en `Galería`, desactivar por completo fondos vivos, `split_dual`, callouts, tarjetas, grano y permitir planos sin Ken Burns agresivo (solo corte/disolución suave). Re-ejecutar planificación de estilos si se cambia antes de renderizar o tras rellenar modo `manual`.
7. **Reparar Precisión de Subtítulos y Modo Mixto:**
   - Mover `-ss` después de `-i` (o usar `atrim`) en `transcriber.py:844` y `audio_analyzer.py:149`.
   - Conservar tiempos palabra-a-palabra reales al editar texto en Revisión (alineando palabras editadas dentro del rango de tiempos originales de la línea) y arreglar `burn-subtitles` (`if clip_obj.subtitles_edited:` + `skip_before_sec`) + `is_short` en `9:16` `full_content`.
   - Arreglar Modo Mixto: eximir los planos `ambient_only` de la evaluación literal en `visual_verifier`, poner el contador `<= 4` en `photo_intelligence.py:735`, impedir que `stock_fetcher.py:912` descargue candidatos rechazados por VLM, y quitar la caché por 2 tokens sin VLM.
   - Limpiar `google/gemini-2.5-flash` del `.env` / `.env.example` usando modelos vigentes (`openai/gpt-4.1-mini` / `deepseek/deepseek-v3.2`) y sacar `topic`/`nouns` de la clave de caché de visión de carpeta para no re-indexar toda la carpeta en cada episodio nuevo.
8. **Completar Bandeja de Revisión, Piloto Automático, Música y Zoom UI:**
   - Botón **"Enviar a Bandeja de revisión"** en vídeos completados e invalidar `render_completed = False` al editar cualquier escena/subtítulo/gancho.
   - Unificar los 4 flags de ejecución en un único selector claro (`Piloto automático` vs `Parar para revisar`) y corregir `confirm_topic_selection`.
   - Añadir normalización `loudnorm` a la pista de música de fondo y aviso visible si falla la carga de pista.
   - Añadir **selector de Zoom / Tamaño de interfaz** (`Normal / Grande / Muy grande` o `90%–130%`) basado en `rem` raíz (`html { font-size }`), arreglando los solapamientos de barras flotantes en `1024px–1440px` y el estado vacío de `Ajustes` cuando aborta una petición.
   - Hacer los porcentajes estrictamente monótonos y no resetear el % de fase a `0%` al fallar o pausar.

### Fase P2 — Rendimiento, Persistencia y Limpieza de Deuda
9. **Eliminar el cuello de botella de 32,9 MB en `/api/jobs`:**
   - Devolver por defecto un resumen ligero en `GET /api/jobs` (sin `precision_words`, `mapped_words`, `logs` ni `candidate_pool`), manteniendo el detalle completo solo en `GET /api/jobs/{job_id}`, y usar una única fuente SSE o polling ligero cuando cambien estados.
10. **Desbloquear el Event Loop y optimizar CPU/RAM/Disco:**
    - Pasar a `run_in_threadpool` las subidas/normalizaciones/llamadas LLM en `routes_jobs.py` y `routes_profiles.py`; sustituir `tkinter` por un selector seguro o endpoint sin bloqueo de hilo.
    - Añadir política de retención/limpieza (botón eliminar job, purga de `cache/stock` por LRU/tamaño máximo y borrado opcional de `clean.wav` / previews antiguos) para recuperar los ~15 GB.
    - Vectorizar la silueta en `diarizer.py` y hacer streaming de audio por chunks en `audio_analyzer` / `diarizer` en audios >1 h.
11. **Limpiar código muerto y aislar tests:**
    - Borrar las 5.351 líneas de las 4 páginas muertas en `frontend/src/pages/` y la duplicación de `CardPattern`.
    - Arreglar `Settings(base_dir=...)` para que derive `processing_dir`, `profiles_dir`, `cache_stock_dir`, `output_dir`, `input_dir` desde `base_dir` cuando se sobrescribe, y purgar los 73 reportes `ep.mp3` de prueba.
    - Sincronizar `requirements.txt` (`edge-tts`, `piper-tts`) con `pyproject.toml` (`pillow-heif`), corregir `cli.py resume --approve` y actualizar `INICIAR_APP.bat` para reconstruir `frontend/dist` si hay cambios.

### Fase P3 — Pulido Final de Experiencia (Ideal para cierre impecable)
12. **Lenguaje claro para cualquier edad:** traducir etiquetas técnicas en UI (`dynaudnorm`, `LUFS`, `CUDA`, `int8`, `VLM`, `Biblia Visual`, `Latido`) a explicaciones humanas con tooltips sencillos, homogeneizar iconos (quitar emojis mezclados en Revisión), corregir contraste pastel en modo claro y pasar modales restantes a `<dialog>` accesible con teclado.
13. **Editor global de subtítulos en Revisión + Recorte/Zoom dentro de `ImageEditorModal`** y actualización de `analytics_studio` (`content_creation`, SRI en Chart.js y escaping completo).
