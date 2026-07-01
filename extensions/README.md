# Extension Source Of Truth

`extensions/telegram-monitor` is the only editable public grpsignal extension
source. Chrome, Edge, and Firefox store packages are generated from that folder
into `dist/*`.

`extensions/tg 0.0.2` and `extensions/tg 0.0.4` are historical local snapshots
only. Old GroupAlert/Facebook folders are historical research material and must
not feed public grpsignal packages.

Keep internal compatibility names such as `groupalert_*` storage keys, report
filenames, message types, and headers unless a separate migration explicitly
changes them.
