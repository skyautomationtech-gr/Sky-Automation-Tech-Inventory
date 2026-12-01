import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT_DIR = process.cwd();
const DHAKA_DATE_PATH = path.resolve(ROOT_DIR, 'src/utils/dhakaDate.ts');
const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', '.aistudio']);

function collectFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (SCAN_EXTENSIONS.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

function getExportedNamesFromDhakaDate(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
  const exported = new Set();

  for (const stmt of sourceFile.statements) {
    const hasExportModifier = Boolean(
      stmt.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword)
    );

    if (hasExportModifier) {
      if (
        ts.isFunctionDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt) ||
        ts.isClassDeclaration(stmt)
      ) {
        if (stmt.name) exported.add(stmt.name.text);
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            exported.add(decl.name.text);
          }
        }
      }
    }

    if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const spec of stmt.exportClause.elements) {
        exported.add(spec.name.text);
      }
    }
  }

  return exported;
}

function resolvesToDhakaDate(fromFile, moduleSpecifier) {
  if (!moduleSpecifier || !moduleSpecifier.includes('dhakaDate')) return false;
  if (moduleSpecifier.startsWith('.')) {
    const candidateBase = path.resolve(path.dirname(fromFile), moduleSpecifier);
    const normalizedCandidate = candidateBase.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, '');
    return normalizedCandidate === DHAKA_DATE_PATH.replace(/\.ts$/, '');
  }
  return (
    moduleSpecifier === '/src/utils/dhakaDate' ||
    moduleSpecifier === '/src/utils/dhakaDate.ts' ||
    moduleSpecifier.endsWith('/utils/dhakaDate') ||
    moduleSpecifier.endsWith('/utils/dhakaDate.ts')
  );
}

function main() {
  if (!fs.existsSync(DHAKA_DATE_PATH)) {
    console.error(`[dhakaDate check] Missing ${DHAKA_DATE_PATH}`);
    process.exit(1);
  }

  const exportedNames = getExportedNamesFromDhakaDate(DHAKA_DATE_PATH);
  const files = collectFiles(ROOT_DIR);
  const errors = [];
  let checkedImportsCount = 0;

  for (const filePath of files) {
    if (path.resolve(filePath) === DHAKA_DATE_PATH) continue;
    const content = fs.readFileSync(filePath, 'utf8');
    if (!content.includes('dhakaDate')) continue;

    const scriptKind = filePath.endsWith('.tsx')
      ? ts.ScriptKind.TSX
      : filePath.endsWith('.ts')
      ? ts.ScriptKind.TS
      : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.JS;

    const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);
    const relPath = path.relative(ROOT_DIR, filePath);

    for (const stmt of sourceFile.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        if (!resolvesToDhakaDate(filePath, spec)) continue;

        const clause = stmt.importClause;
        if (!clause) continue;
        if (clause.name) {
          if (!exportedNames.has('default')) {
            errors.push(`${relPath}: default import "${clause.name.text}" from "${spec}" (no default export)`);
          }
        }
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            const importedName = (el.propertyName || el.name).text;
            checkedImportsCount++;
            if (!exportedNames.has(importedName)) {
              errors.push(`${relPath}: missing named export "${importedName}" from "${spec}"`);
            }
          }
        }
      } else if (
        ts.isExportDeclaration(stmt) &&
        stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const spec = stmt.moduleSpecifier.text;
        if (!resolvesToDhakaDate(filePath, spec)) continue;
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            const importedName = (el.propertyName || el.name).text;
            checkedImportsCount++;
            if (!exportedNames.has(importedName)) {
              errors.push(`${relPath}: missing re-export "${importedName}" from "${spec}"`);
            }
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    console.error('[dhakaDate check] FAILED — missing export(s) detected:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[dhakaDate check] PASSED (${checkedImportsCount} named import(s) verified against ${exportedNames.size} export(s) in src/utils/dhakaDate.ts)`
  );
}

main();
