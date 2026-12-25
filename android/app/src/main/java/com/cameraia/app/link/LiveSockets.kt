package com.cameraia.app.link

import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import javax.net.SocketFactory

/**
 * Conexiones de baja latencia. Sin `tcpNoDelay`, el final de cada cuadro puede esperar decenas de milisegundos a la
 * confirmación del anterior. Con el búfer del sistema pequeño, el video atrasado no se esconde donde la app no lo ve.
 *
 * OkHttp solo usa [createSocket] sin argumentos; las demás formas están porque la clase base las exige.
 */
internal object LiveSockets : SocketFactory() {
    private const val SEND_BUFFER = 64 * 1024

    override fun createSocket(): Socket = Socket().apply {
        tcpNoDelay = true
        sendBufferSize = SEND_BUFFER
    }

    override fun createSocket(host: String?, port: Int): Socket =
        createSocket().apply { connect(InetSocketAddress(host, port)) }

    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int): Socket =
        createSocket().apply {
            bind(InetSocketAddress(localHost, localPort))
            connect(InetSocketAddress(host, port))
        }

    override fun createSocket(host: InetAddress?, port: Int): Socket =
        createSocket().apply { connect(InetSocketAddress(host, port)) }

    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int): Socket =
        createSocket().apply {
            bind(InetSocketAddress(localAddress, localPort))
            connect(InetSocketAddress(address, port))
        }
}
