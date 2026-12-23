/**
 * Static Analysis Script: check-firestore-usage.mjs
 * Scans src/ files for Firestore violations:
 * 1. getDoc inside map/forEach/for loops (N+1 query anti-pattern)
 * 2. Runtime references to removed Pre-Order Reminders, Reports, Help, or preOrderNotifications
 */

import fs from 'fs';
import path from 'path';

const SRC_DIR = path.resolve('src');
let violationsCount = 0;

const FORBIDDEN_REMOVED_PREORDER_TOKENS = [
  'preOrderNotifications',
  'syncDailyTimeBasedReminders',
  'loadPreOrderReportsDataset',
  'evaluateTimeBasedReminderCandidates',
  'RemindersCenterView',
  'PreOrderReportsView',
  'PreOrderHelpView',
];

function walkDir(dir, fileList = []) {
  const files = fs.readdirSync(dir);
  files.forEach((file) => {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      if (file !== 'node_modules' && file !== 'dist') {
        walkDir(filePath, fileList);
      }
    } else if (filePath.endsWith('.ts') || filePath.endsWith('.tsx')) {
      fileList.push(filePath);
    }
  });
  return fileList;
}

function checkFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  const relPath = path.relative(process.cwd(), filePath);

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const trimmed = line.trim();

    // Check 3: getDoc inside map / forEach / for loops
    if (
      trimmed.includes('getDoc(') &&
      (trimmed.includes('.map(') || trimmed.includes('.forEach(') || trimmed.includes('for (') || trimmed.includes('for('))
    ) {
      if (!trimmed.includes('// firestore-ok')) {
        console.error(`[Firestore Linter ERROR] ${relPath}:${lineNum}: N+1 getDoc inside loop: "${trimmed}"`);
        violationsCount++;
      }
    }

    for (const token of FORBIDDEN_REMOVED_PREORDER_TOKENS) {
      if (line.includes(token)) {
        console.error(`[Firestore Linter ERROR] ${relPath}:${lineNum}: Forbidden removed Pre-Order reference "${token}"`);
        violationsCount++;
      }
    }
  });
}

function runLinter() {
  console.log('[check-firestore-usage] Starting static Firestore architecture check...');
  const files = walkDir(SRC_DIR);
  files.forEach(checkFile);

  if (violationsCount > 0) {
    console.error(`[check-firestore-usage] FAILED: Found ${violationsCount} Firestore architectural violation(s).`);
    process.exit(1);
  } else {
    console.log('[check-firestore-usage] PASSED: Zero critical Firestore cost violations found.');
  }
}

runLinter();
