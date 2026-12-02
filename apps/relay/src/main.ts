import { configFromEnv } from './config'
import { startRelay, VERSION } from './server'

const config = configFromEnv()
// MAIL_LOG=1 (development only): print emails to the log instead of sending them.
const relay = await startRelay(config, {
  mailer:
    process.env.MAIL_LOG === '1'
      ? async (m) => console.log(`[mail] to ${m.to}: ${m.subject}\n${m.text}`)
      : undefined,
})
console.log(
  `aitech-relay ${VERSION} listening on ${config.host}:${config.port} (auth: ${relay.access.mode}${
    config.mobileDir ? `, mobile app: /m/` : ''
  }, admin: /admin)`,
)

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void relay.close().then(() => process.exit(0))
  })
}
