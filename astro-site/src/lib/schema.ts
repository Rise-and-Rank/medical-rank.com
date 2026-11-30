// Structured data shared by the article and guide pages.
export type Crumb = { name: string; href: string };

const abs = (href: string, site: URL | undefined) => new URL(href, site).href;

// Home › section › page. The same trail is shown on the page by <Breadcrumbs>.
export function breadcrumbList(crumbs: Crumb[], site: URL | undefined) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: abs(c.href, site) })),
  };
}

// FAQPage from the engine's `faq` frontmatter; the same questions are H3s in the article body.
export function faqPage(faq: { question: string; answer: string }[]) {
  if (!faq.length) return null;
  return {
    '@type': 'FAQPage',
    mainEntity: faq.map((q) => ({ '@type': 'Question', name: q.question, acceptedAnswer: { '@type': 'Answer', text: q.answer } })),
  };
}

export function graph(...nodes: (Record<string, unknown> | null)[]) {
  return { '@context': 'https://schema.org', '@graph': nodes.filter(Boolean) };
}
