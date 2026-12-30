// ヘッダに出す外部リンク (文字のリンク。別タブで開く)。URL が空のものは表示しない。
// label があるものは、その訳語を表示する (無ければ name をそのまま)。
// GitHub はこのフォーク (不具合の報告先)。「支援する」は、元のプロジェクト w-okada/voice-changer の作者の窓口。
export const links: { name: string; url: string; label?: "support" }[] = [
  { name: "GitHub", url: "https://github.com/tstyr/rvc-realtime" },
  { name: "Buy Me a Coffee", label: "support", url: "https://www.buymeacoffee.com/wokad" },
];
