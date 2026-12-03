# Public agents API (for the AFC website)

Read-only. No sign-in and no API key. Only AFC's own website (https://afcollege.edu.au and https://www.afcollege.edu.au) can call it from a browser; other websites are blocked by CORS. Servers and tools such as curl are not affected. To change the list, set `PUBLIC_API_ORIGINS` (comma separated, or `*` to allow any website).
It returns only agents who are **Active** and whom staff have switched on under **Website listing** on the agent record.
Anyone who is suspended, expired, terminated or deleted disappears straight away. Nobody is listed by default.

Base URL: `https://<your-api-host>/api/public`

Limits: 60 requests a minute per visitor address. Responses may be cached for 5 minutes (`Cache-Control: public, max-age=300`),
so the website can also cache them.

## List agents

`GET /agents`

| Query | Meaning |
|---|---|
| `q` | Search the agency name, trading names and city |
| `country` | One country, or several separated by commas: `country=India,Nepal` |
| `city` | Exact city (the city staff typed in Website listing) |
| `marn` | Exact MARN |
| `sort` | `name` (default) or `country` |
| `updated_since` | `YYYY-MM-DD`. Only agents changed on or after that day |
| `page` | Default 1 |
| `limit` | Default 20, largest 100 |

Unknown query names are refused with 400.

```json
{
  "success": true,
  "data": [
    {
      "id": "5f0c...-uuid",
      "name": "Alpha Education",
      "trading_names": ["Alpha Study Abroad"],
      "country": "India",
      "city": "Mumbai",
      "website": "https://alpha.example",
      "marn": "1234567",
      "summary": "Study in Australia since 2010",
      "email": "info@alpha.example",
      "phone": "+91 22 5550 0100"
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "pages": 1 }
}
```

`email` and `phone` appear only when staff ticked "Also show their email and phone" for that agent.
Nothing else about an agent (address, ABN, status, notes, commission, risk, staff names) is ever returned.

## Filter lists (for drop-downs)

`GET /agents/filters` returns the countries and cities that currently have listed agents, with counts:

```json
{ "success": true, "data": { "countries": [{ "name": "India", "count": 2 }], "cities": [{ "country": "India", "name": "Mumbai", "count": 1 }] } }
```

## One agent

`GET /agents/:id` returns the same object as one list item, or 404 if the agent is not listed or not Active.

## Example

```js
const res = await fetch("https://api.example.com/api/public/agents?country=India&q=study&limit=12");
const { data, meta } = await res.json();
```

## For AFC staff

Open an agent record, choose **Website listing**, tick "Show this agent on the AFC website", add the city and a short
description, and Save. Only tick the contact details box when the agent has agreed. Changes are in the audit log.
