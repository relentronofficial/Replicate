# StyleDNA review notes (roadmap task 9)

Status: **not done yet.** This review needs 10 real reference Reels and a live OpenRouter key,
neither of which the development sandbox has. Do not mark the roadmap box until a person has
filled this in.

## How to run it

1. Set `OPENROUTER_API_KEY` in `.env` and start the stack: `docker compose up --build`.
2. For each reference: upload it with any short source, create a Reel, then read its StyleDNA:
   `docker compose exec postgres psql -U replicut -c "select data from style_dnas order by created_at desc limit 1"`.
3. Watch the reference and record below whether each dimension matches what you see.

## Results

| #   | Reference (style) | Pace / cuts | Colour / look | Composition | Captions | Effects | Transitions | Music | Notes |
| --- | ----------------- | ----------- | ------------- | ----------- | -------- | ------- | ----------- | ----- | ----- |
| 1   |                   |             |               |             |          |         |             |       |       |
| 2   |                   |             |               |             |          |         |             |       |       |
| 3   |                   |             |               |             |          |         |             |       |       |
| 4   |                   |             |               |             |          |         |             |       |       |
| 5   |                   |             |               |             |          |         |             |       |       |
| 6   |                   |             |               |             |          |         |             |       |       |
| 7   |                   |             |               |             |          |         |             |       |       |
| 8   |                   |             |               |             |          |         |             |       |       |
| 9   |                   |             |               |             |          |         |             |       |       |
| 10  |                   |             |               |             |          |         |             |       |       |
