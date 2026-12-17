export  const slugify = (input: string): string => {
   const slug = input
       .toLowerCase()
       .replace(/[^a-z0-9]+/g, "-")
       .replace(/^-+|-+$/g, "");
   if (slug.length > 100) return slug.slice(0, 100).replace(/-+$/, "");
   return slug;
};

export const generateProductSlug = (
  name: string,
  existingSlugs: readonly string[] = [],
): string => {
   let base = slugify(name) || "product";
   if (existingSlugs.includes(base)) {
       let i = 2;
    while (existingSlugs.includes(`${base}-${i}`)) i += 1;
    base = `${base}-${i}`;
  }
   return base;
};

export const ensureUniqueSlug = (
  slug: string,
  existingSlugs: readonly string[],
): string => {
  if (!existingSlugs.includes(slug))  return slug;
   let base = slugify(slug) || "product";
     let i = 2;
  while (existingSlugs.includes(`${base}-${i}`)) i += 1;
  return `${base}-${i}`;
};