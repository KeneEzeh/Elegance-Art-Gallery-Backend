export const SEARCH_LIMIT_DEFAULT = 24;
export const SEARCH_LIMIT_MAX = 50;
export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 80;

const BOOLEAN_OPERATORS = /[+\-><()~*"@]/g;

export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, "\\$&");

export const parseSearchQuery = (
	raw: unknown
): { q: string; booleanQuery: string; likePrefix: string } | { error: string } => {
	if (typeof raw !== "string") {
		return { error: "Enter a search term" };
	}

	const q = raw.trim().slice(0, SEARCH_MAX_LENGTH);
	if (q.length < SEARCH_MIN_LENGTH) {
		return { error: "Enter at least 2 characters" };
	}

	const words = q
		.replace(BOOLEAN_OPERATORS, " ")
		.split(/\s+/)
		.map((word) => word.replace(/[^a-zA-Z0-9]/g, ""))
		.filter((word) => word.length >= SEARCH_MIN_LENGTH)
		.slice(0, 8);

	if (words.length === 0) {
		return { error: "Enter a valid search term" };
	}

	return {
		q,
		booleanQuery: words.map((word) => `+${word}*`).join(" "),
		likePrefix: `${escapeLike(q)}%`,
	};
};

export const parseSearchPage = (limitRaw: unknown, offsetRaw: unknown): { limit: number; offset: number } => {
	const parsedLimit = Number(limitRaw);
	const parsedOffset = Number(offsetRaw);
	const limit = Math.min(
		SEARCH_LIMIT_MAX,
		Math.max(1, Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.floor(parsedLimit) : SEARCH_LIMIT_DEFAULT)
	);
	const offset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? Math.floor(parsedOffset) : 0;
	return { limit, offset };
};
