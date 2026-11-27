// Run with `npm test` in vscode/: bundles ssh-tunnel.ts and drives it with a stub ssh process.
const assert = require('assert')
const net = require('net')
const { EventEmitter } = require('events')
const { tunnelArgs, freePort, openTunnel } = require('./.tmp/ssh-tunnel.cjs')

/** Stands in for a spawned ssh: only the surface `openTunnel` touches. */
const fakeChild = () => {
    const child = new EventEmitter()
    child.stderr = new EventEmitter()
    child.exitCode = null
    child.signalCode = null
    child.kills = []
    child.kill = (signal) => {
        child.kills.push(signal)
        child.signalCode = signal
        child.emit('exit', null, signal)
        return true
    }
    child.exit = (code) => { child.exitCode = code; child.emit('exit', code, null) }
    return child
}

/** Hands the stub child to a spawn function, and resolves once the spawn was called. */
const spawnWith = (child) => {
    let started
    const spawned = new Promise((resolve) => { started = resolve })
    return { spawn: () => { started(); return child }, spawned }
}

const listen = () => new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => resolve(server))
})

const portOf = (server) => server.address().port

const closedPort = async () => {
    const server = await listen()
    const port = portOf(server)
    await new Promise((resolve) => server.close(resolve))
    return port
}

;(async () => {
    // The forward always targets the address as seen from the SSH server.
    {
        assert.deepStrictEqual(
            tunnelArgs({ host: 'bastion' }, { host: '10.0.0.12', port: 3306 }, 13306),
            ['-N', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ExitOnForwardFailure=yes',
                '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', '-L', '127.0.0.1:13306:10.0.0.12:3306', 'bastion'],
        )
        // An explicit SSH port goes before the destination.
        assert.deepStrictEqual(
            tunnelArgs({ host: 'root@10.0.0.5', port: 2222 }, { host: 'db.internal', port: 3307 }, 40000),
            ['-N', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ExitOnForwardFailure=yes',
                '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', '-L', '127.0.0.1:40000:db.internal:3307', '-p', '2222', 'root@10.0.0.5'],
        )
    }

    // The allocated port is free to bind.
    {
        const port = await freePort()
        assert.ok(Number.isInteger(port) && port > 0)
        const server = net.createServer()
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
        await new Promise((resolve) => server.close(resolve))
    }

    // ssh reports the forward as ready through the local port; close() stops the process.
    {
        const server = await listen()
        const child = fakeChild()
        const calls = []
        const tunnel = await openTunnel({ host: 'bastion' }, { host: '10.0.0.12', port: 3306 }, {
            freePort: async () => portOf(server),
            spawn: (command, args) => { calls.push({ command, args }); return child },
        })
        assert.strictEqual(tunnel.localPort, portOf(server))
        assert.deepStrictEqual(calls.map((call) => call.command), ['ssh'])
        assert.ok(calls[0].args.includes(`127.0.0.1:${portOf(server)}:10.0.0.12:3306`))
        await tunnel.close()
        assert.deepStrictEqual(child.kills, ['SIGTERM'])
        await new Promise((resolve) => server.close(resolve))
    }

    // A refused key is reported with the ssh message, and the process does not survive.
    {
        const port = await closedPort()
        const child = fakeChild()
        const { spawn, spawned } = spawnWith(child)
        const starting = openTunnel({ host: 'bastion' }, { host: '10.0.0.1', port: 3306 }, { freePort: async () => port, spawn })
        await spawned
        child.stderr.emit('data', Buffer.from('root@101.96.210.78: Permission denied (publickey).\n'))
        child.exit(255)
        await assert.rejects(() => starting, (err) => {
            assert.match(err.message, /Could not start the SSH tunnel through bastion/)
            assert.match(err.message, /Permission denied \(publickey\)/)
            assert.match(err.message, /code 255/)
            return true
        })
        // The process already exited, so there is nothing left to kill.
        assert.deepStrictEqual(child.kills, [])
    }

    // An ssh that never opens the forward is killed instead of being retried forever.
    {
        const port = await closedPort()
        const child = fakeChild()
        await assert.rejects(
            () => openTunnel({ host: 'bastion' }, { host: '10.0.0.1', port: 3306 }, { freePort: async () => port, spawn: () => child, readyTimeoutMs: 150 }),
            /did not become ready within 150 ms/,
        )
        assert.ok(child.kills.includes('SIGTERM'))
    }

    // A missing ssh binary is reported as such.
    {
        const port = await closedPort()
        const child = fakeChild()
        const { spawn, spawned } = spawnWith(child)
        const starting = openTunnel({ host: 'bastion' }, { host: '10.0.0.1', port: 3306 }, { freePort: async () => port, spawn })
        await spawned
        child.emit('error', new Error('spawn ssh ENOENT'))
        await assert.rejects(() => starting, /could not be started: spawn ssh ENOENT/)
    }

    console.log('ssh-tunnel: all assertions passed')
})().catch((err) => { console.error(err); process.exit(1) })
