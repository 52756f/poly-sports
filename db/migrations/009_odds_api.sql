-- The Odds API (free plan, 500 credits/month) as a second source of 1X2 odds for football strategy B.
-- Only /odds calls cost credits (1 per call with regions=eu, markets=h2h; empty answers are free).
-- daily_cap 15 ≈ 500 / 31 days; stop when fewer than 10 credits are left this month.
INSERT INTO ps_api_budget (api, daily_cap, monthly_reserve) VALUES ('theoddsapi', 15, 10) ON CONFLICT DO NOTHING;
