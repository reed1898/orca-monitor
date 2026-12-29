# Codex scanner measurements for v1.8.2

Each run used a new Node 22.24.0 process, an isolated temporary home, a 384 MiB V8 old-space limit and synthetic data. The harness invokes the collector's history scan, counts bytes returned by file reads and reports the process high-water RSS from Node's resourceUsage in KiB. It forces GC between scans to compare retained heap. The baseline was eacf1ee64692dad36cc5a9b485d5a99f842a1d42.

| Case | Peak RSS KiB | Cold bytes | Unchanged bytes per scan | Bytes after 314-byte append | Expected and observed tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline, 1 dense file | 235936 | 67019066 | 0 | 67019380 | 40 → 60 |
| Patch, same file | 56976 | 67019130 | 0 | 442 | 40 → 60 |
| Patch, 200 sparse files | 74848 | 10420012634 | 0 | 442 | 8000 → 8020 |

The append repeats one cumulative count before advancing it. The patch checks 64 bytes at the old boundary and saves 64 at the new boundary. An unfinished record can also replay up to 1 MiB. In a separate five-scan run with injected I/O failures, the baseline attempted five reads and the patch attempted one. Both reported zero tokens with the file unavailable from startup. The patch flagged incomplete data.

The large run used 6.01 GB and 3.65 GB files plus 198 smaller files. Sparse holes simulate overlong lines between known token records. Only the patch ran this case. Dense token events still require memory proportional to event count for history and trends. The bounded reader does not cap all worker or host memory. Growth checks assume append-only writes with a matching device, inode and boundary sample. A concurrent in-place rewrite preserving that sample can escape detection.

The small run's post-GC heap stayed below 4.5 MB in both versions. The result demonstrates transient allocation pressure. It cannot establish a leak or attribute a specific host peak to this plugin.

To reproduce, use the same scripts/codex-rss.cjs harness for both revisions. Follow its header to bundle each collector separately and run each mode in a fresh process. Use a sparse-capable filesystem for the large case.
