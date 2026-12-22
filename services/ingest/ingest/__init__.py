"""CiteDesk ingest service."""

import os

# ONNX Runtime, which runs the embedding model, sends usage events to Microsoft
# unless this is set before it loads. This file runs before any other module of
# the service, so the switch is always off in time.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"
