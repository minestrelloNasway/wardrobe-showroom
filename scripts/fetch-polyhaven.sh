#!/usr/bin/env bash
# Downloads the CC0 source assets from Poly Haven (https://polyhaven.com) into .cache/polyhaven.
# The processed, compressed versions live in public/assets and are committed; this is only
# needed to rebuild them (npm run assets).
set -euo pipefail
OUT=".cache/polyhaven"; mkdir -p "$OUT"/{tex,hdri,models}
UA="wardrobe-showroom-assets/1.0"
get() { [ -s "$2" ] || { mkdir -p "$(dirname "$2")"; curl -fsSL --retry 3 --max-time 900 -A "$UA" -o "$2" "$1"; }; }

# PBR textures: id:resolution
for spec in marble_01:2k oak_veneer_01:2k white_plaster_02:1k yellow_flower_mulch:1k bark_willow_02:1k sandstone_blocks_08:1k \
            wool_boucle:2k; do
  id=${spec%%:*}; res=${spec##*:}
  for map in diff nor_gl arm; do
    # a few sets name the colour map "albedo" instead of "diff"
    get "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/$res/$id/${id}_${map}_$res.jpg" "$OUT/tex/$id/${id}_${map}.jpg" 2>/dev/null ||
      get "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/$res/$id/${id}_albedo_$res.jpg" "$OUT/tex/$id/${id}_${map}.jpg"
  done
done
# 4K sources for the near surfaces in Ultra (deck oak, travertine floor)
for id in oak_veneer_01 marble_01; do
  for map in diff nor_gl arm; do
    get "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/4k/$id/${id}_${map}_4k.jpg" "$OUT/tex4k/$id/${id}_${map}.jpg"
  done
done

# HDRI sky (soft partly-cloudy midday, no ground)
get "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/farm_field_puresky_1k.hdr" "$OUT/hdri/sky_1k.hdr"
get "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/farm_field_puresky_2k.hdr" "$OUT/hdri/sky_2k.hdr"
get "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/farm_field_puresky_4k.hdr" "$OUT/hdri/sky_4k.hdr"
# the winter one (an even overcast)
get "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/snow_field_2_puresky_2k.hdr" "$OUT/hdri/sky_winter_2k.hdr"
get "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/snow_field_2_puresky_4k.hdr" "$OUT/hdri/sky_winter_4k.hdr"

# Plant models (glTF 1k)
for id in fern_02 calathea_orbifolia_01 potted_plant_01 potted_plant_02; do
  dir="$OUT/models/$id"; mkdir -p "$dir"
  [ -s "$dir/files.json" ] || curl -fsSL -A "$UA" "https://api.polyhaven.com/files/$id" -o "$dir/files.json"
  python3 -I - "$dir/files.json" <<'PY' | while read -r url path; do get "$url" "$dir/$path"; done
import json, sys
g = json.load(open(sys.argv[1]))['gltf']['1k']['gltf']
print(g['url'], g['url'].rsplit('/', 1)[1])
for k, v in g.get('include', {}).items(): print(v['url'], k)
PY
done
echo "Poly Haven assets ready in $OUT"
