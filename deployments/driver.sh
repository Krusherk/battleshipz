#!/bin/bash
cd ~/workspace/zama-battleship
fails=0
for i in $(seq 1 40); do
  if grep -q '"step":"done"' deployments/smoke-sepolia.log.jsonl; then break; fi
  RESUME_GAME_ID=3 npx hardhat run scripts/smoke-sepolia.ts --network sepolia >> deployments/smoke-run3.log 2>&1
  ec=$?
  echo "CHUNK $i exit=$ec $(date -u +%FT%TZ)" >> deployments/smoke-run3.log
  if grep -q '"step":"done"' deployments/smoke-sepolia.log.jsonl; then break; fi
  if [ $ec -ne 0 ]; then fails=$((fails+1)); echo "consecutive failures: $fails" >> deployments/smoke-run3.log; if [ $fails -ge 3 ]; then echo "DRIVER_STOP_FAILED" >> deployments/smoke-run3.log; break; fi; else fails=0; fi
  sleep 5
done
echo "DRIVER_DONE $(date -u +%FT%TZ)" >> deployments/smoke-run3.log
