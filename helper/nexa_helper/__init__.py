"""NEXA's Python helper: screen reading and control, OCR and voice for the agent.

The TypeScript agent starts this helper and talks to it over stdin/stdout,
one JSON object per line. It opens no network ports.
"""

PROTOCOL_VERSION = 1
