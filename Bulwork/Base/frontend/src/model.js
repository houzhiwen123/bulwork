export const ROUTES = Object.freeze([
  { path: "/", label: "Markets", icon: "⌂", evidence: "TARGET-CONFIRMED" },
  { path: "/portfolio", label: "Portfolio", icon: "$", evidence: "TARGET-CONFIRMED" },
  { path: "/dash", label: "Dashboard", icon: "◉", evidence: "TARGET-CONFIRMED" },
  { path: "/keepers", label: "Keepers", icon: "▥", evidence: "TARGET-CONFIRMED" }
]);

export const KEEPER_PUBLIC_SURFACE = Object.freeze({
  observedAt: "2026-11-19T14:20:00+08:00",
  classification: "TARGET-CONFIRMED PUBLIC RENDERED UI",
  intro: "2factor utilizes dynamic market making vaults (keepers) to maintain system health, provide liquidity, and protect depositors from negative yield conditions.",
  cards: [
    {
      id: "both",
      title: "Both Keepers",
      suggested: true,
      audience: "You hold cbBTC and want ~1x exposure",
      bring: "cbBTC or USDC",
      metricLabel: "EXPOSURE",
      metric: "~1.00x cbBTC",
      description: "Splits your deposit across the Sr and Jr keepers at the target ratio, simulating roughly 1x cbBTC exposure. Because it adds to both sides at once it moves the collateral balance far less, so the protocol can absorb more capital."
    },
    {
      id: "junior",
      title: "cbBTC-Jr Keeper",
      suggested: false,
      audience: "You hold cbBTC and want more exposure",
      bring: "cbBTC",
      metricLabel: "EXPOSURE",
      metric: "~1.33x cbBTC",
      description: "Deploys as much as it can into cbBTC-Jr for more exposure. It moves out when the cost of leverage exceeds the exposure it gives you, and back in when it's favorable again."
    },
    {
      id: "senior",
      title: "cbBTC-Sr Keeper",
      suggested: false,
      audience: "You hold dollars and want stable yield",
      bring: "USDC",
      metricLabel: "YIELD",
      metric: "6 – 10% APY",
      description: "Deploys as much as it can into cbBTC-Sr to earn yield. It moves out when the rate turns negative, and back in when it's positive again."
    }
  ],
  unknowns: [
    "Target Keeper state after a signed transaction and broadcast",
    "Dual-Keeper deposit and withdrawal execution",
    "Wallet-specific activity and capacity behavior",
    "Target fixed-tranche batch redeem ABI beyond the observed selector"
  ]
});

export const TARGET_SNAPSHOT = Object.freeze({
  observedAt: "2026-11-19T15:10:00+08:00",
  network: "Base",
  mode: "PUBLIC-READ-ONLY",
  dashboard: {
    aum: "$363,009.50",
    juniorRate: "-3.74%",
    seniorRate: "+12.36%",
    currentExposure: "1.33x",
    sevenDayExposure: "1.33x",
    multiplierDr: "1.00",
    systemDr: "1.05",
    nextRollover: "1d 5h",
    rolloverAmount: "$21.0K",
    rolloverCapital: "$213.3K"
  },
  junior: {
    slug: "junior",
    symbol: "cbBTC-Jr",
    title: "cbBTC Junior",
    tone: "violet",
    badge: "Leveraged",
    metricLabel: "Current exposure",
    metricValue: "1.33x",
    sevenDayValue: "1.33x",
    chartTitle: "Leverage multiple",
    chartTarget: "1.33x",
    description: "Buy-and-hold leverage. cbBTC Junior provides Kelly-optimized BTC exposure suitable for long-duration allocation.",
    callout: "cbBTC Junior targets Kelly-optimal leverage. It provides moderate, sustainable, leveraged Bitcoin exposure designed for long-term allocation.",
    detail: [
      ["Description", "cbBTC Junior is a leveraged perpetual that provides increased Bitcoin exposure without liquidation risk."],
      ["Target Exposure (Volatility Multiple)", "The target multiple is 1.33x. Actual exposure moves around that target and is periodically rebalanced."],
      ["Funding Rate", "cbBTC Junior periodically pays cbBTC Senior holders in exchange for its leveraged exposure."]
    ],
    points: [1.318, 1.329, 1.334, 1.331, 1.337, 1.333, 1.341, 1.335, 1.332, 1.336, 1.333]
  },
  senior: {
    slug: "senior",
    symbol: "cbBTC-Sr",
    title: "cbBTC Senior",
    tone: "sage",
    badge: "Protected",
    metricLabel: "APY",
    metricValue: "9.00%",
    sevenDayValue: "9.62%",
    chartTitle: "Annual Interest Rate",
    chartTarget: "",
    description: "Cash-and-carry yield. cbBTC Senior is a stable asset that is first-loss protected by cbBTC Junior. It harvests yield from demand for leverage.",
    callout: "cbBTC Senior provides stable yield backed by Bitcoin collateral. It is a protected carry position that harvests yield from demand for leverage.",
    detail: [
      ["Description", "cbBTC Senior is a Bitcoin-backed yield-bearing perpetual. It receives funding payments from cbBTC Junior holders."],
      ["Yield Source", "Yield comes from the funding rate paid by cbBTC Junior holders and changes with system utilization and market conditions."],
      ["Redemption", "The public product surface describes instant redemption with no fixed lockup period; actual output still depends on liquidity and fees."]
    ],
    points: [9.8, 11.1, 8.1, 9.7, 8.4, 9.2, 7.3, 10.1, 6.0, 5.2, 9.0]
  },
  reserves: {
    junior: [
      ["Junior", "23d", "78.4%", "0.2932"],
      ["Junior", "16d", "68.4%", "0.3629"],
      ["Junior", "9d", "58.4%", "0.1921"],
      ["cbBTC", "—", "—", "2.8524"]
    ],
    senior: [
      ["Senior", "23d", "178.4%", "0.374151"],
      ["Senior", "16d", "168.4%", "0.530561"],
      ["Senior", "9d", "158.4%", "0.328828"],
      ["cbBTC", "—", "—", "0.000000"]
    ]
  }
});

export const RESEARCH_STATES = Object.freeze({
  wallet: "DISCONNECTED",
  dataSource: "TARGET-SNAPSHOT",
  transactionMode: "READ-ONLY",
  keeperDetail: "UNKNOWN"
});

export function normalizeRoute(pathname) {
  if (pathname === "/junior" || pathname === "/senior" || pathname === "/portfolio" || pathname === "/dash" || pathname === "/keepers" || pathname === "/keepers/advanced" || pathname === "/keepers/activity") return pathname;
  return "/";
}

export function assetForRoute(pathname) {
  return pathname === "/senior" ? TARGET_SNAPSHOT.senior : TARGET_SNAPSHOT.junior;
}
