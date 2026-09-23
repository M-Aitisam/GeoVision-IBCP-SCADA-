"""Read-only single-scene benchmark: python -m app.ingestion.benchmark_sentinel1.

Uses the production ROI, preparation, combined reducer and split VV/VH groups.
No database writes. Each group is timed independently, without application retries.
"""
import argparse
from dataclasses import replace
from datetime import date
from time import perf_counter

from app.ingestion.extractor import Extractor
from app.ingestion.config import ingestion_settings
from app.ingestion.gee_client import EarthEngineClient, scrub
from app.ingestion.registry import DATASETS, Reducer
from app.ingestion.roi import ROIResolver


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", type=date.fromisoformat, default=date(2016, 1, 1))
    parser.add_argument("--end", type=date.fromisoformat, default=date(2016, 1, 8))
    parser.add_argument("--image-id", help="Optional system:index within the date window")
    parser.add_argument("--all-country", action="store_true", help="Remove the province filter")
    parser.add_argument("--dual-pol", action="store_true", help="Select a scene with both VV and VH")
    args = parser.parse_args()
    if args.end <= args.start:
        parser.error("--end must be after --start (exclusive)")
    settings = ingestion_settings.model_copy(update={"GEE_ROI_PROVINCES": ""}) if args.all_country else ingestion_settings
    client = EarthEngineClient(settings)
    roi = ROIResolver(client, settings).resolve()
    config = DATASETS["sentinel1"]
    ex = Extractor(client, roi)
    collection = ex.build_collection(config, args.start, args.end)
    if args.dual_pol:
        collection = collection.filter(client.ee.Filter.listContains("transmitterReceiverPolarisation", "VH"))
    if args.image_id:
        collection = collection.filter(client.ee.Filter.eq("system:index", args.image_id))
    image = collection.sort("system:time_start").first()
    info = image.toDictionary(["system:index", "transmitterReceiverPolarisation"]).getInfo()
    if not info.get("system:index"):
        raise RuntimeError("No matching Sentinel-1 image; choose another window")
    print(f"ROI={roi.source}; regions={len(roi)}; image={info['system:index']}; "
          f"scale={config.reduce_scale}m; tileScale={config.tile_scale}", flush=True)
    groups = [("VV", "water_fraction")]
    if "VH" in info.get("transmitterReceiverPolarisation", []):
        groups.append(("VH",))
    failed = False
    for names in groups:
        group = replace(config, bands=tuple(b for b in config.bands if b.band in names),
                        derived=tuple(d for d in config.derived if d.metric in names))
        reduced = ex._prepare_image(image, group).select(list(names)).reduceRegions(
            collection=roi.feature_collection, reducer=ex._reducer_for(Reducer.MEAN),
            scale=group.reduce_scale, tileScale=group.tile_scale,
        )
        started = perf_counter()
        try:
            result = reduced.getInfo()
            print(f"bands={names}: OK features={len(result.get('features', []))}", flush=True)
        except Exception as exc:
            failed = True
            print(f"bands={names}: FAILED {scrub(str(exc))}", flush=True)
        finally:
            print(f"bands={names}: wall_seconds={perf_counter() - started:.2f}", flush=True)
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
