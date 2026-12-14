package ai.factory.droidoffice.core
data class OfficeEndpoint<Auth>(val base: String, val auth: Auth, val officeId: String) {
    fun forOffice(requestedId: String, activeId: String?): OfficeEndpoint<Auth>? = takeIf { officeId == requestedId && activeId == requestedId }
}
