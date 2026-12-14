package ai.factory.droidoffice.core
object ModelEffort {
    fun shown(picked: String?, supported: List<String>, ownDefault: String?): String? = picked?.takeIf { it in supported } ?: ownDefault?.takeIf { it in supported }
    fun defaultOf(model: String?, own: String?, droidModel: String?, droidDefault: String?): String? = if (model != null && model == droidModel) droidDefault ?: own else own
}
