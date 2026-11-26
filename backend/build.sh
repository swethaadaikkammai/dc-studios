#!/bin/bash
# Railway build script - runs before start
set -e
echo "Running seed script..."
python scripts/seed.py
echo "Seed complete."
