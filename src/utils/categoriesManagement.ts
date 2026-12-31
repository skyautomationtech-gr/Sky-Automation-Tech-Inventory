import type { Category, Product, UserProfile } from '../types';
import { normalizeAttributeCompareKey, normalizeAttributeName } from './productVariants';

export type CategoryLevel = 'main' | 'sub' | 'child';

export const MAX_CATEGORY_NAME_LENGTH = 60;
export const CATEGORIES_REFRESH_COOLDOWN_MS = 15_000;

export interface CategoryPermissions {
  canView: boolean;
  canWrite: boolean;
}

export interface CategoryNodeMetrics {
  directProductCount: number;
  rollupProductCount: number;
  directChildCount: number;
  totalSubCount: number;
  totalChildCount: number;
  descendantIds: string[];
  descendantNames: string[];
  descendantActiveProductCount: number;
  isUnused: boolean;
}

export interface CategoryTreeNode {
  category: Category;
  normalizedLevel: CategoryLevel;
  children: CategoryTreeNode[];
  pathNames: string[];
  metrics: CategoryNodeMetrics;
  isOrphan?: boolean;
}

export interface CategoriesSummary {
  totalCategories: number;
  mainCount: number;
  subCount: number;
  childCount: number;
  unusedCount: number | null;
  hasProductData: boolean;
}

export interface FilteredCategoryTreeResult {
  nodes: CategoryTreeNode[];
  autoExpandedIds: string[];
  matchedNodeIds: Set<string>;
  visibleCount: number;
}

export interface CategoryNameValidationResult {
  valid: boolean;
  normalizedName: string;
  isDuplicate: boolean;
  matchedExistingName?: string;
  error?: string;
}

/**
 * Aligns UI permissions strictly with firestore.rules (`match /categories/{docId}`):
 * - read: `isWorkingOrExempt()` (active staff/manager/admin/superadmin)
 * - write: `isAdminWorking()` (`superadmin`, `super_admin`, `admin` ONLY)
 */
export function getCategoryPermissions(
  user?: Pick<UserProfile, 'role' | 'active' | 'status'> | null
): CategoryPermissions {
  if (!user) {
    return { canView: false, canWrite: false };
  }
  const role = String(user.role || '').toLowerCase();
  const isReseller = role === 'reseller';
  const isAdmin = role === 'superadmin' || role === 'super_admin' || role === 'admin';
  const isWorkingRole = isAdmin || role === 'manager' || role === 'staff';

  if (isReseller || !isWorkingRole) {
    return { canView: false, canWrite: false };
  }

  return {
    canView: true,
    canWrite: isAdmin,
  };
}

export function formatCategoryNumber(value: number | null | undefined): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Math.trunc(num).toLocaleString('en-US');
}

export function getCategoriesRefreshCooldownSec(
  lastRefreshAt: number,
  now: number = Date.now(),
  cooldownMs: number = CATEGORIES_REFRESH_COOLDOWN_MS
): number {
  if (!lastRefreshAt) return 0;
  const elapsed = now - lastRefreshAt;
  if (elapsed >= cooldownMs) return 0;
  return Math.ceil((cooldownMs - elapsed) / 1000);
}

export function resolveCategoryLevel(cat?: Pick<Category, 'level'> | null): CategoryLevel {
  if (cat?.level === 'sub' || cat?.level === 'child') return cat.level;
  return 'main';
}

/**
 * Formats stored category names gently without aggressive ALL-CAPS shouting:
 * - Preserves normal mixed-case / Title Case names as entered (e.g. "Smart Watches", "Phones & Tablets")
 * - Converts pure ALL-CAPS strings (with >= 4 letters) to clean Title Case while preserving short acronyms/parentheticals cleanly
 */
export function formatCategoryDisplayName(rawName?: string | null): string {
  const clean = normalizeAttributeName(rawName);
  if (!clean) return 'Unnamed';
  const lettersOnly = clean.replace(/[^A-Za-z]/g, '');
  if (lettersOnly.length >= 4 && lettersOnly === lettersOnly.toUpperCase()) {
    return clean
      .split(' ')
      .map((word) => {
        if (!word) return word;
        if (/^\(?[A-Z]{2,3}\)?$/.test(word)) return word;
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      })
      .join(' ');
  }
  return clean;
}

/**
 * Indexes active (non-archived) product IDs by category name strings using exact existing match rules:
 * `p.category === name || p.mainCategory === name || p.subCategory === name || p.childCategory === name`
 */
function buildProductIdsByCategoryNameMap(
  products: ReadonlyArray<Product>
): { byExactName: Map<string, Set<string>>; hasProductData: boolean } {
  const byExactName = new Map<string, Set<string>>();
  const hasProductData = products.length > 0;

  for (const p of products) {
    if (!p || p.archived || !p.id) continue;
    const names = [p.category, p.mainCategory, p.subCategory, p.childCategory];
    for (const raw of names) {
      if (typeof raw !== 'string' || !raw) continue;
      let set = byExactName.get(raw);
      if (!set) {
        set = new Set<string>();
        byExactName.set(raw, set);
      }
      set.add(p.id);
    }
  }

  return { byExactName, hasProductData };
}

function unionProductSets(sets: ReadonlyArray<Set<string> | undefined>): Set<string> {
  const merged = new Set<string>();
  for (const s of sets) {
    if (!s) continue;
    s.forEach((id) => merged.add(id));
  }
  return merged;
}

/**
 * Builds the 3-level Main -> Sub -> Child hierarchy and computes distinct product roll-up counts
 * strictly from in-memory `categories` & `products` (ZERO Firestore reads).
 */
export function buildCategoryTree(
  categories: ReadonlyArray<Category>,
  products: ReadonlyArray<Product>
): {
  roots: CategoryTreeNode[];
  summary: CategoriesSummary;
  nodeById: Record<string, CategoryTreeNode>;
} {
  const { byExactName, hasProductData } = buildProductIdsByCategoryNameMap(products);

  const validCats = categories.filter((c): c is Category => Boolean(c && c.id));
  const catById = new Map<string, Category>();
  validCats.forEach((c) => catById.set(c.id, c));

  const mainCats = validCats.filter((c) => resolveCategoryLevel(c) === 'main');
  const subCats = validCats.filter((c) => resolveCategoryLevel(c) === 'sub');
  const childCats = validCats.filter((c) => resolveCategoryLevel(c) === 'child');

  const subsByMainId = new Map<string, Category[]>();
  const orphanSubs: Category[] = [];
  for (const sub of subCats) {
    const pid = sub.parentId || '';
    const parent = catById.get(pid);
    if (parent && resolveCategoryLevel(parent) === 'main') {
      const list = subsByMainId.get(pid) || [];
      list.push(sub);
      subsByMainId.set(pid, list);
    } else {
      orphanSubs.push(sub);
    }
  }

  const childrenBySubId = new Map<string, Category[]>();
  const orphanChildren: Category[] = [];
  for (const child of childCats) {
    const pid = child.parentId || '';
    const parent = catById.get(pid);
    if (parent && resolveCategoryLevel(parent) === 'sub') {
      const list = childrenBySubId.get(pid) || [];
      list.push(child);
      childrenBySubId.set(pid, list);
    } else {
      orphanChildren.push(child);
    }
  }

  const nodeById: Record<string, CategoryTreeNode> = {};
  let unusedCount = 0;

  const buildChildNode = (child: Category, pathNames: string[], isOrphan = false): CategoryTreeNode => {
    const directSet = byExactName.get(child.name) || new Set<string>();
    const isUnused = hasProductData && directSet.size === 0;
    if (isUnused) unusedCount += 1;

    const node: CategoryTreeNode = {
      category: child,
      normalizedLevel: 'child',
      children: [],
      pathNames,
      isOrphan,
      metrics: {
        directProductCount: directSet.size,
        rollupProductCount: directSet.size,
        directChildCount: 0,
        totalSubCount: 0,
        totalChildCount: 0,
        descendantIds: [],
        descendantNames: [],
        descendantActiveProductCount: 0,
        isUnused,
      },
    };
    nodeById[child.id] = node;
    return node;
  };

  const buildSubNode = (sub: Category, parentPath: string[], isOrphan = false): CategoryTreeNode => {
    const subPath = [...parentPath, sub.name];
    const childList = childrenBySubId.get(sub.id) || [];
    const childNodes = childList.map((ch) => buildChildNode(ch, [...subPath, ch.name]));

    const directSet = byExactName.get(sub.name) || new Set<string>();
    const childSets = childList.map((ch) => byExactName.get(ch.name));
    const descendantProductSet = unionProductSets(childSets);
    const rollupSet = unionProductSets([directSet, descendantProductSet]);

    const isUnused = hasProductData && rollupSet.size === 0 && childNodes.length === 0;
    if (isUnused) unusedCount += 1;

    const node: CategoryTreeNode = {
      category: sub,
      normalizedLevel: 'sub',
      children: childNodes,
      pathNames: subPath,
      isOrphan,
      metrics: {
        directProductCount: directSet.size,
        rollupProductCount: rollupSet.size,
        directChildCount: childNodes.length,
        totalSubCount: 0,
        totalChildCount: childNodes.length,
        descendantIds: childNodes.map((n) => n.category.id),
        descendantNames: childNodes.map((n) => n.category.name),
        descendantActiveProductCount: descendantProductSet.size,
        isUnused,
      },
    };
    nodeById[sub.id] = node;
    return node;
  };

  const roots: CategoryTreeNode[] = mainCats.map((main) => {
    const mainPath = [main.name];
    const subList = subsByMainId.get(main.id) || [];
    const subNodes = subList.map((s) => buildSubNode(s, mainPath));

    const directSet = byExactName.get(main.name) || new Set<string>();
    const descendantIds: string[] = [];
    const descendantNames: string[] = [];
    const descendantSets: Array<Set<string> | undefined> = [];
    let totalChildCount = 0;

    for (const sNode of subNodes) {
      descendantIds.push(sNode.category.id);
      descendantNames.push(sNode.category.name);
      descendantSets.push(byExactName.get(sNode.category.name));
      totalChildCount += sNode.children.length;
      for (const cNode of sNode.children) {
        descendantIds.push(cNode.category.id);
        descendantNames.push(cNode.category.name);
        descendantSets.push(byExactName.get(cNode.category.name));
      }
    }

    const descendantProductSet = unionProductSets(descendantSets);
    const rollupSet = unionProductSets([directSet, descendantProductSet]);
    const isUnused = hasProductData && rollupSet.size === 0 && subNodes.length === 0;
    if (isUnused) unusedCount += 1;

    const node: CategoryTreeNode = {
      category: main,
      normalizedLevel: 'main',
      children: subNodes,
      pathNames: mainPath,
      metrics: {
        directProductCount: directSet.size,
        rollupProductCount: rollupSet.size,
        directChildCount: subNodes.length,
        totalSubCount: subNodes.length,
        totalChildCount,
        descendantIds,
        descendantNames,
        descendantActiveProductCount: descendantProductSet.size,
        isUnused,
      },
    };
    nodeById[main.id] = node;
    return node;
  });

  // Preserve orphan nodes visibly at root level if any exist in legacy data
  for (const orphanSub of orphanSubs) {
    roots.push(buildSubNode(orphanSub, [], true));
  }
  for (const orphanChild of orphanChildren) {
    roots.push(buildChildNode(orphanChild, [orphanChild.name], true));
  }

  return {
    roots,
    nodeById,
    summary: {
      totalCategories: validCats.length,
      mainCount: mainCats.length,
      subCount: subCats.length,
      childCount: childCats.length,
      unusedCount: hasProductData ? unusedCount : null,
      hasProductData,
    },
  };
}

/**
 * Filters the tree by live search query (at any level) and/or `unusedOnly` toggle.
 * When a child or sub node matches, returns ancestor IDs in `autoExpandedIds`
 * so matched paths expand automatically.
 */
export function filterCategoryTree(params: {
  roots: ReadonlyArray<CategoryTreeNode>;
  search: string;
  unusedOnly: boolean;
  hasProductData: boolean;
}): FilteredCategoryTreeResult {
  const query = normalizeAttributeCompareKey(params.search);
  const useUnusedFilter = params.unusedOnly && params.hasProductData;

  if (!query && !useUnusedFilter) {
    return {
      nodes: [...params.roots],
      autoExpandedIds: [],
      matchedNodeIds: new Set<string>(),
      visibleCount: params.roots.length,
    };
  }

  const autoExpanded = new Set<string>();
  const matchedNodeIds = new Set<string>();

  const matchesText = (node: CategoryTreeNode) =>
    !query || normalizeAttributeCompareKey(node.category.name).includes(query);

  const matchesUnused = (node: CategoryTreeNode) =>
    !useUnusedFilter || node.metrics.isUnused;

  const nodeSelfMatches = (node: CategoryTreeNode) => matchesText(node) && matchesUnused(node);

  const filterNode = (
    node: CategoryTreeNode,
    ancestorIds: string[]
  ): CategoryTreeNode | null => {
    const selfMatch = nodeSelfMatches(node);
    if (selfMatch) {
      matchedNodeIds.add(node.category.id);
    }

    const filteredChildren: CategoryTreeNode[] = [];
    for (const child of node.children) {
      const keptChild = filterNode(child, [...ancestorIds, node.category.id]);
      if (keptChild) {
        filteredChildren.push(keptChild);
      }
    }

    // If a descendant matched, automatically mark all ancestors as needing expansion
    if (filteredChildren.length > 0) {
      autoExpanded.add(node.category.id);
      for (const aid of ancestorIds) {
        autoExpanded.add(aid);
      }
    }

    if (selfMatch) {
      // If user searched specifically for a Main node (with no child matches), keep its children hidden unless expanded manually;
      // if descendants also matched, show matched descendants!
      return {
        ...node,
        children: filteredChildren.length > 0 ? filteredChildren : node.children,
      };
    }

    if (filteredChildren.length > 0) {
      return {
        ...node,
        children: filteredChildren,
      };
    }

    return null;
  };

  const nodes: CategoryTreeNode[] = [];
  for (const root of params.roots) {
    const kept = filterNode(root, []);
    if (kept) nodes.push(kept);
  }

  return {
    nodes,
    autoExpandedIds: Array.from(autoExpanded),
    matchedNodeIds,
    visibleCount: nodes.length,
  };
}

/**
 * Validates category name against:
 * - non-empty after trim
 * - max length (60)
 * - case-insensitive & whitespace-normalized duplicate check among siblings sharing (level, parentId)
 */
export function validateCategoryNameInput(params: {
  rawName: string;
  level: CategoryLevel;
  parentId: string | null;
  existingCategories: ReadonlyArray<Category>;
  editingId?: string | null;
}): CategoryNameValidationResult {
  const normalizedName = normalizeAttributeName(params.rawName);
  if (!normalizedName) {
    return {
      valid: false,
      normalizedName,
      isDuplicate: false,
      error: 'ক্যাটেগরির নাম লিখুন।',
    };
  }

  if (normalizedName.length > MAX_CATEGORY_NAME_LENGTH) {
    return {
      valid: false,
      normalizedName,
      isDuplicate: false,
      error: `ক্যাটেগরির নাম সর্বোচ্চ ${formatCategoryNumber(MAX_CATEGORY_NAME_LENGTH)} অক্ষরের মধ্যে হতে হবে।`,
    };
  }

  const targetCompareKey = normalizeAttributeCompareKey(normalizedName);
  const targetParentId = params.level === 'main' ? null : (params.parentId || null);

  const duplicate = params.existingCategories.find((cat) => {
    if (!cat || cat.id === params.editingId) return false;
    const catLevel = resolveCategoryLevel(cat);
    const catParentId = catLevel === 'main' ? null : (cat.parentId || null);
    if (catLevel !== params.level || catParentId !== targetParentId) return false;
    return normalizeAttributeCompareKey(cat.name) === targetCompareKey;
  });

  if (duplicate) {
    const cleanExisting = normalizeAttributeName(duplicate.name);
    return {
      valid: false,
      normalizedName,
      isDuplicate: true,
      matchedExistingName: cleanExisting,
      error: `একই প্যারেন্টের অধীনে "${cleanExisting}" নামে ক্যাটেগরি আগে থেকেই আছে।`,
    };
  }

  return {
    valid: true,
    normalizedName,
    isDuplicate: false,
  };
}

/**
 * Produces exact arguments compatible with existing `addCategory` / `updateCategory`.
 */
export function buildCategoryWriteArgs(params: {
  rawName: string;
  level: CategoryLevel;
  parentId: string | null;
}): {
  name: string;
  level: CategoryLevel;
  parentId: string | null;
} {
  return {
    name: normalizeAttributeName(params.rawName),
    level: params.level,
    parentId: params.level === 'main' ? null : (params.parentId || null),
  };
}
