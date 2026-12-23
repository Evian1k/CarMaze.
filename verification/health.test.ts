import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const query = mock(async () => [{ result: 1 }])
mock.module('@/backend/db', () => ({ db: { $queryRaw: query } }))

const { GET } = await import('@/app/api/health/route')

function getHealth() {
  return GET(new NextRequest('http://localhost/api/health'), { params: Promise.resolve({}) })
}

test('GET /api/health returns 200 when the database responds', async () => {
  const response = await getHealth()
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    service: 'carmaze', status: 'ok', checks: { database: 'connected' },
  })
})

test('GET /api/health returns 503 when the database query fails', async () => {
  query.mockRejectedValueOnce(new Error('Database unavailable'))
  const response = await getHealth()
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({
    service: 'carmaze', status: 'degraded', checks: { database: 'error' },
  })
})
