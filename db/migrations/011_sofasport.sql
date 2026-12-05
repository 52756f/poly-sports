-- SofaSport (RapidAPI) budget: Basic plan 200 requests/month, every request beyond that is billed ($0.002).
-- Hard stop: never go below 10 remaining (2026-12-05: 199 left after the first probe).
INSERT INTO ps_api_budget (api, daily_cap, monthly_reserve, quota_limit, quota_remaining)
VALUES ('sofasport', 190, 10, 200, 199) ON CONFLICT DO NOTHING;
