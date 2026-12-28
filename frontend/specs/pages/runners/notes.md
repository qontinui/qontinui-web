# Runners

## Next steps are an assumption

No served field says what a device needs. `components/runners/deviceAttention.ts`
maps served state to a next step from what the runner is known to do:

- Errored, with a UI error or crash served: restart the runner. The backend
  serves a connected device as healthy, so an errored one is not connected.
- Offline: only starting the runner brings it back.
- Degraded without a socket: the runner redials by itself.
- A credential measured as unusable: Authenticate, unless an authorization is
  already waiting for the runner to collect it.
- Anything else reads "next step unknown".

If the runner's behaviour changes, change that mapping. A served next step
should replace it.
