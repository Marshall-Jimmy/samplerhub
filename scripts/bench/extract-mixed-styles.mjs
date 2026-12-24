// Wave-3 codemod: in MIXED `style={{ ... }}` objects (static literals + dynamic
// expressions), lift ONLY the static literal properties into the component's
// existing CSS Module (class prefix `p*`) and keep the dynamic properties inline.
// This makes the boundary crisp: CSS owns static styling, inline owns runtime
// values (data colors, conditionals, CSS custom properties, spreads).
//
// Ant Design components are skipped (inline intentionally overrides AntD classes).
//
// Usage:
//   node scripts/bench/extract-mixed-styles.mjs <file.tsx> [--apply]
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
const APPLY = process.argv.includes('--apply');
if (!file) { console.error('Usage: extract-mixed-styles.mjs <file.tsx> [--apply]'); process.exit(2); }

const src = fs.readFileSync(file, 'utf8');
const base = path.basename(file, '.tsx');
const cssFile = path.join(path.dirname(file), `${base}.module.css`);
const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const UNITLESS = new Set([
  'animationIterationCount','aspectRatio','borderImageOutset','borderImageSlice','borderImageWidth',
  'boxFlex','boxFlexGroup','boxOrdinalGroup','columnCount','columns','flex','flexGrow','flexPositive',
  'flexShrink','flexNegative','flexOrder','gridArea','gridRow','gridRowEnd','gridRowSpan','gridRowStart',
  'gridColumn','gridColumnEnd','gridColumnSpan','gridColumnStart','fontWeight','lineClamp','lineHeight',
  'opacity','order','orphans','scale','tabSize','widows','zIndex','zoom','fillOpacity','floodOpacity',
  'stopOpacity','strokeDasharray','strokeDashoffset','strokeMiterlimit','strokeOpacity','strokeWidth',
]);
const propToCss = name => name.replace(/([A-Z])/g, '-$1').toLowerCase();

function literalValue(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { ok: true, css: node.text };
  if (ts.isNumericLiteral(node)) return { ok: true, css: node.text };
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword) return { ok: true, css: node.getText(sf) };
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
    return { ok: true, css: '-' + node.operand.text };
  }
  return { ok: false };
}

function staticProp(prop, skipFontFamily = false) {
  if (!ts.isPropertyAssignment(prop)) return null;
  const name = prop.name.getText(sf).replace(/^['"]|['"]$/g, '');
  if (name.startsWith('--')) return null;
  // The global glass adapter resets native buttons with
  // `html[data-theme^="glass-"] button { font-family: inherit }` (specificity 0,1,1),
  // which outranks any single module class (0,1,0). An inline font-family on a
  // <button> is therefore the only way it can win, so never lift it.
  if (skipFontFamily && name === 'fontFamily') return null;
  const val = literalValue(prop.initializer);
  if (!val.ok) return null;
  let v = val.css;
  if (ts.isNumericLiteral(prop.initializer) || (ts.isPrefixUnaryExpression(prop.initializer) && ts.isNumericLiteral(prop.initializer.operand))) {
    if (!UNITLESS.has(name) && v !== '0') v += 'px';
  }
  return { css: `  ${propToCss(name)}: ${v};` };
}

function findClassName(attributes) {
  for (const a of attributes) if (ts.isJsxAttribute(a) && a.name.getText(sf) === 'className') return a;
  return null;
}
function mergeClassName(existing, clsExpr) {
  if (!existing || !existing.initializer) return `className={${clsExpr}}`;
  const init = existing.initializer;
  if (ts.isStringLiteral(init)) return `className={\`${init.text} \${${clsExpr}}\`}`;
  if (ts.isJsxExpression(init) && init.expression) {
    const e = init.expression;
    if (ts.isStringLiteral(e)) return `className={\`${e.text} \${${clsExpr}}\`}`;
    if (ts.isNoSubstitutionTemplateLiteral(e)) return `className={\`${e.text} \${${clsExpr}}\`}`;
    return `className={\`\${${e.getText(sf)}} \${${clsExpr}}\`}`;
  }
  return `className={\`\${${init.getText(sf)}} \${${clsExpr}}\`}`;
}

const antdComponents = new Set();
const usedIds = new Set();
for (const st of sf.statements) {
  if (ts.isImportDeclaration(st) && st.moduleSpecifier.text === 'antd' &&
      st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
    for (const el of st.importClause.namedBindings.elements) antdComponents.add(el.name.text);
  }
}
for (const m of src.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) usedIds.add(m[1]);
for (const m of src.matchAll(/\(([^()]*)\)\s*=>/g)) {
  for (const p of m[1].split(',')) { const id = p.trim().split(/[:=]/)[0].trim(); if (/^[A-Za-z_$][\w$]*$/.test(id)) usedIds.add(id); }
}
for (const m of src.matchAll(/^import\s+([A-Za-z_$][\w$]*)\s/gm)) usedIds.add(m[1]);
for (const m of src.matchAll(/^(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) usedIds.add(m[1]);
for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)) usedIds.add(m[1]);
let alias = 's';
// Reuse the alias already bound to this component's CSS Module, if any.
const existingImport = src.match(new RegExp(`^import\\s+([A-Za-z_$][\\w$]*)\\s+from\\s+['"]\\./${base}\\.module\\.css['"]`, 'm'));
if (existingImport) alias = existingImport[1];
else for (const cand of ['s', 'sInline', 'sExt', 'inlineStyles']) if (!usedIds.has(cand)) { alias = cand; break; }

const edits = [];
const sigToClass = new Map();
const classRules = [];
let extracted = 0, staticPropsCount = 0, antdKept = 0, skippedSpread = 0, svgKept = 0;

function visit(node) {
  if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.attributes) {
    const tag = node.tagName.getText(sf);
    const attrs = node.attributes.properties;
    let styleAttr = null;
    for (const a of attrs) if (ts.isJsxAttribute(a) && a.name.getText(sf) === 'style') { styleAttr = a; break; }
    if (styleAttr && antdComponents.has(tag)) { antdKept++; }
    // <svg> roots are overridden by host CSS (AntD's .ant-btn-icon svg, glass icon
    // rules) with higher specificity than a single module class — keep inline.
    else if (styleAttr && tag === 'svg') { svgKept++; }
    else if (styleAttr?.initializer && ts.isJsxExpression(styleAttr.initializer)) {
      const expr = styleAttr.initializer.expression;
      if (expr && ts.isObjectLiteralExpression(expr)) {
        // A spread that appears BEFORE a static prop can carry the same key: inline
        // wins over class, so lifting the static prop would flip the winner. Skip
        // such objects entirely (conservative). Spreads AFTER all static props are
        // safe: they stay inline and keep overriding the lifted class, as before.
        const skipFont = tag === 'button';
        let spreadSeen = false, risky = false, sawStatic = false;
        for (const prop of expr.properties) {
          if (ts.isSpreadAssignment(prop)) { if (!sawStatic) spreadSeen = true; }
          else if (staticProp(prop, skipFont)) {
            if (spreadSeen) risky = true;
            sawStatic = true;
          }
        }
        if (risky) { skippedSpread++; }
        else {
        const staticDecls = [], dynamicTexts = [];
        for (const prop of expr.properties) {
          const sp = staticProp(prop, skipFont);
          if (sp) { staticDecls.push(sp.css); staticPropsCount++; }
          else dynamicTexts.push(prop.getText(sf));
        }
        // Only MIXED objects (both static and dynamic); pure-static already done in wave 1/2.
        if (staticDecls.length > 0 && dynamicTexts.length > 0) {
          const css = staticDecls.join('\n');
          let cls = sigToClass.get(css);
          if (!cls) {
            cls = `p${classRules.length + 1}`;
            sigToClass.set(css, cls);
            classRules.push({ cls, css, lines: [] });
          }
          const line = sf.getLineAndCharacterOfPosition(styleAttr.getStart(sf)).line + 1;
          classRules.find(r => r.cls === cls).lines.push(line);
          const clsExpr = `${alias}.${cls}`;
          const cn = findClassName(attrs);
          const newStyle = `style={{ ${dynamicTexts.join(', ')} }}`;
          if (cn) {
            edits.push({ start: cn.getStart(sf), end: cn.getEnd(), text: mergeClassName(cn, clsExpr) });
            edits.push({ start: styleAttr.getStart(sf), end: styleAttr.getEnd(), text: newStyle });
          } else {
            edits.push({ start: styleAttr.getStart(sf), end: styleAttr.getEnd(), text: `className={${clsExpr}} ${newStyle}` });
          }
          extracted++;
        }
        }
      }
    }
  }
  ts.forEachChild(node, visit);
}
visit(sf);

const cssBody = classRules.map(r => `/* lines: ${r.lines.join(', ')} */\n.${r.cls} {\n${r.css}\n}`).join('\n\n') + '\n';

console.log(`FILE ${file}`);
console.log(`  split ${extracted} mixed styles -> ${staticPropsCount} static props in ${classRules.length} new classes`);
console.log(`  kept ${antdKept} inline styles on Ant Design components, ${svgKept} on <svg> roots`);
console.log(`  skipped ${skippedSpread} objects whose spread precedes a static prop`);
if (!APPLY) { console.log(cssBody); process.exit(0); }
if (extracted === 0) { console.log('SKIP'); process.exit(0); }

edits.sort((a, b) => b.start - a.start);
let out = src;
for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

// Import alias reuse: check if this file already imports from `./<base>.module.css`.
const importLine = `import ${alias} from './${base}.module.css';`;
if (!out.includes(importLine) && !out.includes(`'./${base}.module.css'`)) {
  let lastEnd = 0;
  for (const st of sf.statements) if (ts.isImportDeclaration(st)) lastEnd = Math.max(lastEnd, st.getEnd());
  const preEdits = edits.filter(e => e.start < lastEnd).sort((a, b) => b.start - a.start);
  let insertPos = lastEnd;
  for (const e of preEdits) insertPos += e.text.length - (e.end - e.start);
  out = out.slice(0, insertPos) + '\n' + importLine + out.slice(insertPos);
}

// Append to existing CSS module (if present) or create it.
const existingCss = fs.existsSync(cssFile) ? fs.readFileSync(cssFile, 'utf8') : '';
fs.writeFileSync(file, out, 'utf8');
fs.writeFileSync(cssFile, (existingCss ? existingCss.replace(/\s*$/, '') + '\n\n' : '') + cssBody, 'utf8');
console.log('APPLIED');
