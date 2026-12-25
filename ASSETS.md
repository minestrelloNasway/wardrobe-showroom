# Ассеты и лицензии

Всё, что лежит в `public/assets` и попадает в сборку, перечислено здесь.

**Итог проверки (2026-12-18, страница лицензии Poly Haven сверена).** Каждый ассет разрешено распространять публично. Ассетов с непонятной или запрещающей лицензией нет.

## Poly Haven — CC0 (общественное достояние)

Источник: https://polyhaven.com. Лицензия CC0 1.0 на все ассеты сайта: https://polyhaven.com/license. Можно копировать, менять и распространять, в том числе коммерчески, без указания авторства. Авторов указываем из уважения.

Все ID проверены через API Poly Haven (`api.polyhaven.com/info/<id>`). Исходники скачивает `scripts/fetch-polyhaven.sh`. Сжатые версии делают `scripts/build-textures.mjs` и `scripts/build-plants.mjs`.

### Текстуры

| Файл в `public/assets/tex` | Ассет Poly Haven | Авторы | Что с ним сделано |
|---|---|---|---|
| `travertine_{diff,nor,arm}.webp`, `travertine4k_{diff,nor}.webp` | [marble_01](https://polyhaven.com/a/marble_01) | Rob Tuytel | WebP 2K; 4K только для Ultra |
| `oak_{diff,nor,arm}.webp`, `oak4k_{diff,nor}.webp` | [oak_veneer_01](https://polyhaven.com/a/oak_veneer_01) | Jenelle van Heerden | WebP 2K; 4K только для Ultra |
| `plaster_{diff,nor,arm}.webp` | [white_plaster_02](https://polyhaven.com/a/white_plaster_02) | Rob Tuytel | WebP 1K |
| `mulch_{diff,nor,arm}.webp` | [yellow_flower_mulch](https://polyhaven.com/a/yellow_flower_mulch) | Dimitrios Savva | WebP 1K |
| `bark_{diff,nor,arm}.webp` | [bark_willow_02](https://polyhaven.com/a/bark_willow_02) | Charlotte Baglioni | WebP 1K |
| `limestone_{diff,nor,arm}.webp` | [sandstone_blocks_08](https://polyhaven.com/a/sandstone_blocks_08) | Rob Tuytel | WebP 1K |
| `rug_{diff,nor,arm}.webp` | [wool_boucle](https://polyhaven.com/a/wool_boucle) | colormass, Rico Cilliers | взят только рельеф (normal); цвет и AO выведены из него |
| `sky.jpg`, `sky4k.jpg` | [farm_field_puresky](https://polyhaven.com/a/farm_field_puresky) (HDRI) | Dimitrios Savva, Jarod Guest | HDR 2K → LDR JPEG для вида сквозь купол; `sky4k.jpg` только для Ultra: HDR 4K, та же экспозиция, обрезан на 5° выше горизонта (4096×968) |
| `sky-winter.jpg`, `sky-winter4k.jpg` | [snow_field_2_puresky](https://polyhaven.com/a/snow_field_2_puresky) (HDRI) | Jarod Guest, Sergej Majboroda | зимнее небо, грузится только зимой вместо обычного; HDR 2K и 4K → JPEG, холоднее и контрастнее; `sky-winter4k.jpg` только для Ultra |

### Растения (glTF → GLB, meshopt, текстуры 1K WebP)

| Файл в `public/assets/models` | Ассет Poly Haven | Авторы | Используется |
|---|---|---|---|
| `calathea_orbifolia_01.glb` | [calathea_orbifolia_01](https://polyhaven.com/a/calathea_orbifolia_01) | Rob Tuytel, Rico Cilliers | да |
| `fern_02.glb` | [fern_02](https://polyhaven.com/a/fern_02) | Rob Tuytel, Rico Cilliers | да |
| `potted_plant_01.glb` | [potted_plant_01](https://polyhaven.com/a/potted_plant_01) | Rico Cilliers | да |
| `potted_plant_02.glb` | [potted_plant_02](https://polyhaven.com/a/potted_plant_02) | Rico Cilliers | да |

Две модели, которые не использовались (`pachira_aquatica_01`, `shrub_02`), удалены из репозитория в части C этапа 4. В истории git они остались; они тоже CC0.

## Сделано в этом проекте (процедурно, свои)

Эти файлы сгенерированы скриптами репозитория. Чужого исходного материала в них нет.

| Файл | Скрипт | Что это |
|---|---|---|
| `models/mannequin.glb` | `scripts/build-mannequin.mjs` | гладкий манекен без лица из функции расстояния (SDF), marching cubes, meshopt |
| `tex/moss_{diff,nor,arm}.webp` | `scripts/build-textures.mjs` | процедурный подушечный мох (шумы Ворли и value noise) |
| `tex/foliage_{diff,nor}.webp`, `tex/foliage2k_{diff,nor}.webp` | `scripts/build-foliage.mjs` | атлас веточек оливы и листьев самшита, нарисованный кодом; 2K только для Ultra, тот же рисунок лист в лист |
| `tex/fir_diff.webp` | `scripts/build-fir.mjs` | две веточки хвои с прозрачностью, нарисованы кодом; грузится только зимой, 54 КБ |
| снег на куполе | `src/scene/winterDome.js` | рисует шейдер стекла, шум считается в браузере, только зимой |
| снегопад | `src/scene/snowfall.js` | точки в шейдере, только зимой |
| ёлка, её огоньки, игрушки и кадка, хвоя и ветки в клумбах | `src/scene/fir.js`, `src/scene/winter.js`, `src/scene/winterBeds.js` | геометрия строится в браузере, только зимой |
| деревья, кадки, дека, зал | `src/scene/*.js` | геометрия строится в браузере |

## Шрифты — SIL Open Font License 1.1

Подключены через npm-пакеты Fontsource и встраиваются в сборку. В репозитории самих файлов шрифтов нет. OFL разрешает встраивать и распространять шрифты вместе с сайтом, но запрещает продавать сами шрифты отдельно.

| Шрифт | Пакет | Начертания | Источник |
|---|---|---|---|
| Cormorant Garamond | `@fontsource/cormorant-garamond` | 500, 600; кириллица и латиница | https://github.com/CatharsisFonts/Cormorant |
| Manrope | `@fontsource-variable/manrope` | вариативный | https://github.com/googlefonts/manrope |

Тексты лицензий лежат в пакетах: `node_modules/@fontsource/cormorant-garamond/LICENSE` и `node_modules/@fontsource-variable/manrope/LICENSE`.

## Библиотеки (код, npm)

| Пакет | Лицензия |
|---|---|
| three | MIT |
| postprocessing | Zlib |
| n8ao | ISC |
| @sparkjsdev/spark | MIT |

Инструменты сборки ассетов (sharp, gltf-transform, meshoptimizer, draco3dgltf, isosurface, vite) в сайт не попадают.

## Сканы образов

Сканы (`*.ply`, `*.spz`, `*.splat`, `*.ksplat`) в репозиторий не коммитятся никогда, это закреплено в `.gitignore`. Это личные материалы. Для публичного сайта их нужно хранить отдельно и указывать в `config.json` полным https-адресом.
