package ai.factory.droidoffice.core
object EffortDial {
    val colors: Map<Effort, Long> = mapOf(Effort.Low to 0xFFFFFFFF, Effort.Medium to 0xFFFFDACB, Effort.High to 0xFFFDB497, Effort.XHigh to 0xFFF78C61, Effort.Max to 0xFFEE6018)
    private val names = mapOf(Effort.Low to "Low", Effort.Medium to "Medium", Effort.High to "High", Effort.XHigh to "Extra high", Effort.Max to "Max")
    fun fraction(e: Effort): Float = (e.ordinal + 1) / Effort.entries.size.toFloat()
    fun label(e: Effort): String = "${names.getValue(e)} effort"
}
