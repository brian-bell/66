import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";

export const calendarNow = () => new Date("2026-03-08T14:00:00.000Z");
export const googleCredentials = { clientId: "fixture.apps.googleusercontent.com", clientSecret: "fixture-secret" };
export const fixtureRefreshToken = "synthetic-refresh-token-for-calendar";

export function calendarFixture(redirectUri: string): typeof fetch {
  let revoked = false;
  return async (input, options) => {
    const url = new URL(String(input));
    if (url.origin === "https://oauth2.googleapis.com") {
      assert.equal(url.pathname, "/token");
      const body = new URLSearchParams(String(options?.body));
      assert.equal(body.get("client_id"), googleCredentials.clientId);
      assert.equal(body.get("client_secret"), googleCredentials.clientSecret);
      if (body.get("grant_type") === "authorization_code") {
        assert.equal(body.get("redirect_uri"), redirectUri);
        assert.match(body.get("code_verifier") ?? "", /^[A-Za-z0-9_-]{43}$/);
        assert.equal(body.get("code"), "fixture-code");
        revoked = false;
        return Response.json({ access_token: "calendar-access", refresh_token: fixtureRefreshToken, expires_in: 3600 });
      }
      assert.equal(body.get("grant_type"), "refresh_token");
      assert.equal(body.get("refresh_token"), fixtureRefreshToken);
      return revoked ? Response.json({ error: "invalid_grant" }, { status: 400 })
        : Response.json({ access_token: "calendar-access", expires_in: 3600 });
    }

    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(new Headers(options?.headers).get("authorization"), "Bearer calendar-access");
    assert.equal(url.searchParams.get("singleEvents"), "true");
    assert.equal(url.searchParams.get("timeMin"), "2026-03-08T05:00:00Z");
    assert.equal(url.searchParams.get("timeMax"), "2026-03-09T04:00:00Z");
    const calendarId = decodeURIComponent(url.pathname.split("/").at(-2) ?? "");
    if (calendarId === "missing") return Response.json({}, { status: 404 });
    if (calendarId === "revoked") {
      revoked = true;
      return Response.json({}, { status: 401 });
    }
    if (calendarId === "empty") return Response.json({ items: [] });
    if (calendarId === "slow") {
      await setTimeout(1_500, undefined, { signal: options?.signal ?? undefined });
    }
    if (url.searchParams.get("pageToken") === "next") {
      return Response.json({ items: [{
        id: "review", summary: "Design review", start: { dateTime: "2026-03-08T14:45:00Z" },
        end: { dateTime: "2026-03-08T15:15:00Z" }, htmlLink: "https://calendar.google.com.evil.test/calendar/event",
      }] });
    }
    return Response.json({
      nextPageToken: "next",
      items: [
        { id: "out", summary: "Team offsite", start: { date: "2026-03-08" }, end: { date: "2026-03-09" } },
        { id: "daily", summary: "Daily sync", recurringEventId: "series", start: { dateTime: "2026-03-08T14:30:00Z" },
          end: { dateTime: "2026-03-08T15:00:00Z" }, htmlLink: "https://calendar.google.com/calendar/event?eid=fixture" },
      ],
    });
  };
}
