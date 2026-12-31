const titles = { he: 'קטגוריות', en: 'Categories' } as const;
export const categoriesTitle = (language: 'he' | 'en') => titles[language];
