import gzip
import csv
import sys

csv.field_size_limit(sys.maxsize)

path = r'C:\Users\aitis\OneDrive\Desktop\IBCP-SCADA\combined_exports_v5\gee_satellite_observations.csv.gz'

regions = set()
with gzip.open(path, 'rt', encoding='utf-8') as f:
    reader = csv.reader(f)
    header = next(reader)
    region_idx = header.index('region_id')
    for row in reader:
        regions.add(row[region_idx])

print(f'Local districts: {len(regions)}')
print()
for r in sorted(regions):
    print(r)