'use client';

import { useState } from 'react';
import { useTrace } from '@/context/TraceContext';

export interface SimilarTaskItem {
  id: string;
  title: string;
  description?: string;
  status: string;
  authorId: string;
  similarity: number;
}

export function SemanticSearchWidget() {
  const { sendRequest } = useTrace();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SimilarTaskItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchedLabel, setSearchedLabel] = useState<string | null>(null);

  const handleSearch = async (e: React.SubmitEvent) => {
    e.preventDefault();
    const cleanQuery = query.trim();
    if (!cleanQuery || isSearching) return;

    setIsSearching(true);
    try {
      const encoded = encodeURIComponent(cleanQuery);
      const data = await sendRequest<SimilarTaskItem[]>(
        'GET',
        `/tasks/search/similar?query=${encoded}&limit=5`,
      );
      setResults(data ?? []);
      setSearchedLabel(`По запросу: «${cleanQuery}»`);
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div className="mt-4 p-4 rounded-xl border border-cyan-800/50 bg-cyan-950/10 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-cyan-400">
          🧠 Семантический AI-поиск по смыслу (pgvector + cosine distance &lt;=&gt;)
        </span>
        <span className="text-[11px] font-mono text-slate-500">
          GET /tasks/search/similar
        </span>
      </div>

      <form onSubmit={handleSearch} className="flex gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Введите смысл (например: ускорение работы базы данных)..."
          className="flex-1 border border-slate-700 rounded-lg px-3 py-2 text-sm bg-transparent focus:border-cyan-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={isSearching || !query.trim()}
          className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-medium transition whitespace-nowrap"
        >
          {isSearching ? '⏳ Ищем...' : 'Найти похожие'}
        </button>
      </form>

      {searchedLabel && (
        <div className="space-y-2 pt-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{searchedLabel}</span>
            <button
              type="button"
              onClick={() => {
                setResults([]);
                setSearchedLabel(null);
                setQuery('');
              }}
              className="text-slate-500 hover:text-slate-300 underline"
            >
              Очистить
            </button>
          </div>

          {results.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">
              Похожих задач с векторным эмбеддингом не найдено
            </p>
          ) : (
            <ul className="divide-y divide-slate-800 border border-slate-800 rounded-lg overflow-hidden">
              {results.map((item) => {
                const matchPercent = Math.max(0, Math.round(item.similarity * 100));
                return (
                  <li
                    key={item.id}
                    className="p-3 flex items-center justify-between gap-3 bg-slate-300"
                  >
                    <div className="space-y-0.5">
                      <div className="text-sm font-medium text-slate-700">
                        {item.title}
                      </div>
                      {item.description && (
                        <div className="text-xs text-slate-400">
                          {item.description}
                        </div>
                      )}
                    </div>

                    <span
                      title={`Cosine similarity: ${item.similarity}`}
                      className={`text-xs font-mono px-2.5 py-1 rounded-full border whitespace-nowrap ${
                        matchPercent >= 70
                          ? 'bg-emerald-950/80 text-emerald-400 border-emerald-700'
                          : 'bg-slate-800 text-cyan-300 border-slate-700'
                      }`}
                    >
                      Сходство: {matchPercent}% ({item.similarity})
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
