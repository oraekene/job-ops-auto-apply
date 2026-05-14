const ATS_PATTERNS = [
  { id: 'greenhouse' as const, pattern: 'boards.greenhouse.io' },
  { id: 'lever' as const, pattern: 'lever.co' },
];

chrome.tabs.onUpdated.addListener((tabId: number, changeInfo: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab | undefined) => {
  if (changeInfo.status !== 'complete' || !tab?.url) return;
  const matched = ATS_PATTERNS.find(ats => tab.url!.includes(ats.pattern));
  if (!matched) return;
  chrome.scripting.executeScript({ target: { tabId }, files: ['content-script.js'] }).catch(() => {});
});
