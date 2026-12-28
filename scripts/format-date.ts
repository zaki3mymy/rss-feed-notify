// CLI で日時を日本時間の「2026-11-13 12:00」の形で表示する

const DATE_FORMAT = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Asia/Tokyo",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

export function formatDate(date: Date): string {
	const part = Object.fromEntries(
		DATE_FORMAT.formatToParts(date).map(({ type, value }) => [type, value]),
	);
	return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
}
