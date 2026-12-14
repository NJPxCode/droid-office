@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)
package ai.factory.droidoffice.data
import kotlinx.cinterop.*
import platform.Foundation.NSData
import platform.Foundation.create
internal fun NSData.toBytes(): ByteArray = bytes?.readBytes(length.toInt()) ?: byteArrayOf()
internal fun ByteArray.toData(): NSData = if (isEmpty()) NSData() else usePinned { NSData.create(bytes = it.addressOf(0), length = size.toULong()) }
