#!/usr/bin/env bash
# Downloads the public evaluation data into data/ (not committed).
# InfoLossQA: annotations CC BY 4.0, code MIT (Trienes et al., ACL 2024).
set -euo pipefail
mkdir -p data
if [ ! -d data/InfoLossQA ]; then
  git clone --depth 1 https://github.com/jantrienes/InfoLossQA.git data/InfoLossQA
fi
echo "InfoLossQA ready: data/InfoLossQA/data/infolossqa-v1.0"
