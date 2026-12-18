---
"mirakl-bridge": patch
---

Text from the marketplace inside `structuredContent` is now cleaned like the enveloped text: control, bidirectional and zero-width characters are removed and look-alikes of the envelope marker are neutralised. The result's `_meta["mirakl-bridge/result"]` carries `structuredUntrusted: true`, a reminder that those strings are data. Clients that pass `structuredContent` to a model should treat it as data, not instructions.
