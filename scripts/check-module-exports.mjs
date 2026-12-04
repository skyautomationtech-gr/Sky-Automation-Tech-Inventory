import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT_DIR = process.cwd();
const SRC_DIR = path.resolve(ROOT_DIR, 'src');
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', '.aistudio']);
const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

function collectFiles(dir) {
  if (!fs.existsSync(dir)) return [];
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

function fileExistsExactCase(filePath) {
  if (!fs.existsSync(filePath)) return false;
  let cur = path.resolve(filePath);
  const root = path.parse(cur).root;
  while (cur !== root) {
    const parent = path.dirname(cur);
    const base = path.basename(cur);
    const entries = fs.readdirSync(parent);
    if (!entries.includes(base)) return false;
    cur = parent;
  }
  return true;
}

function main() {
  const srcFiles = collectFiles(SRC_DIR);
  const configPath = ts.findConfigFile(ROOT_DIR, ts.sys.fileExists, 'tsconfig.json');
  if (!configPath) {
    console.error('[module-exports check] Missing tsconfig.json');
    process.exit(1);
  }
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT_DIR);
  const program = ts.createProgram(srcFiles, { ...parsed.options, noEmit: true });
  const checker = program.getTypeChecker();

  const errors = [];
  let checkedCount = 0;

  for (const sf of program.getSourceFiles()) {
    const absPath = path.resolve(sf.fileName);
    if (!absPath.startsWith(SRC_DIR)) continue;
    const relPath = path.relative(ROOT_DIR, absPath);

    const checkSpecifier = (spec, checkFn) => {
      if (!spec.startsWith('.')) return;
      if (spec.endsWith('.css') || spec.endsWith('.svg') || spec.endsWith('.png') || spec.endsWith('.jpg') || spec.endsWith('.json')) {
        const rawTarget = path.resolve(path.dirname(absPath), spec);
        if (!fileExistsExactCase(rawTarget)) {
          errors.push(`${relPath}: missing static asset "${spec}"`);
        }
        return;
      }

      const resolved = ts.resolveModuleName(spec, absPath, parsed.options, ts.sys);
      if (!resolved.resolvedModule) {
        errors.push(`${relPath}: cannot resolve module "${spec}"`);
        return;
      }

      const targetFile = path.resolve(resolved.resolvedModule.resolvedFileName);
      if (!fileExistsExactCase(targetFile)) {
        errors.push(`${relPath}: case mismatch or missing file for "${spec}" -> ${path.relative(ROOT_DIR, targetFile)}`);
        return;
      }

      const targetSf = program.getSourceFile(resolved.resolvedModule.resolvedFileName);
      if (!targetSf) return;
      const targetSym = checker.getSymbolAtLocation(targetSf);
      const exportMap = new Map();
      if (targetSym) {
        for (const sym of checker.getExportsOfModule(targetSym)) {
          exportMap.set(sym.name, sym);
        }
      }
      checkFn(exportMap, targetFile);
    };

    const visit = (node) => {
      // Static imports
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        const clause = node.importClause;
        if (clause) {
          checkSpecifier(spec, (exportMap) => {
            if (clause.name) {
              checkedCount++;
              if (!exportMap.has('default')) {
                errors.push(`${relPath}: missing default export from "${spec}" (imported as "${clause.name.text}")`);
              }
            }
            if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
              for (const el of clause.namedBindings.elements) {
                const importedName = (el.propertyName || el.name).text;
                checkedCount++;
                if (!exportMap.has(importedName)) {
                  errors.push(`${relPath}: missing named export "${importedName}" from "${spec}"`);
                }
              }
            }
          });
        }
      }

      // Named re-exports: export { a, b } from './foo'
      if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.exportClause &&
        ts.isNamedExports(node.exportClause)
      ) {
        const spec = node.moduleSpecifier.text;
        checkSpecifier(spec, (exportMap) => {
          for (const el of node.exportClause.elements) {
            const exportedName = (el.propertyName || el.name).text;
            checkedCount++;
            if (!exportMap.has(exportedName)) {
              errors.push(`${relPath}: missing re-export "${exportedName}" from "${spec}"`);
            }
          }
        });
      }

      // Dynamic import('./foo').then((m) => ({ default: m.ExportName })) and lazyWithRetry(() => import('./foo'), ..., { exportName })
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length >= 1 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        const spec = node.arguments[0].text;
        checkSpecifier(spec, (exportMap) => {
          checkedCount++;
          // Case A: import('./foo').then(m => ({ default: m.Something }))
          const parent = node.parent;
          if (
            parent &&
            ts.isPropertyAccessExpression(parent) &&
            parent.name.text === 'then' &&
            parent.parent &&
            ts.isCallExpression(parent.parent) &&
            parent.parent.arguments.length >= 1
          ) {
            const cb = parent.parent.arguments[0];
            if ((ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && cb.parameters.length >= 1) {
              const paramName = ts.isIdentifier(cb.parameters[0].name) ? cb.parameters[0].name.text : null;
              if (paramName) {
                const scanProp = (sub) => {
                  if (
                    ts.isPropertyAccessExpression(sub) &&
                    ts.isIdentifier(sub.expression) &&
                    sub.expression.text === paramName
                  ) {
                    const accessed = sub.name.text;
                    checkedCount++;
                    if (!exportMap.has(accessed)) {
                      errors.push(`${relPath}: dynamic import("${spec}") accesses missing export "${accessed}"`);
                    }
                  }
                  ts.forEachChild(sub, scanProp);
                };
                scanProp(cb.body);
              }
            }
          }

          // Case B: lazyWithRetry(() => import('./foo'), '...', { exportName: '...' })
          let cursor = node.parent;
          while (cursor && !ts.isCallExpression(cursor)) {
            cursor = cursor.parent;
          }
          if (
            cursor &&
            ts.isCallExpression(cursor) &&
            ts.isIdentifier(cursor.expression) &&
            cursor.expression.text === 'lazyWithRetry'
          ) {
            let expectedExport = 'default';
            const optsArg = cursor.arguments[2];
            if (optsArg && ts.isObjectLiteralExpression(optsArg)) {
              for (const prop of optsArg.properties) {
                if (
                  ts.isPropertyAssignment(prop) &&
                  ts.isIdentifier(prop.name) &&
                  prop.name.text === 'exportName' &&
                  ts.isStringLiteral(prop.initializer)
                ) {
                  expectedExport = prop.initializer.text;
                }
              }
            }
            checkedCount++;
            if (!exportMap.has(expectedExport)) {
              errors.push(
                `${relPath}: lazyWithRetry("${spec}") expects missing export "${expectedExport}"`
              );
            }
          }
        });
      }

      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  if (errors.length > 0) {
    console.error('[module-exports check] FAILED — invalid import/export(s) detected:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`[module-exports check] PASSED (${checkedCount} import/export binding(s) verified across ${srcFiles.length} file(s))`);
}

main();
