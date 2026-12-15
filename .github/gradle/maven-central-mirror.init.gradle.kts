// Maven Central answers GitHub's shared runner addresses with 429 Too Many
// Requests for longer than any retry (run 49114291672), and a 429 on the first
// build leaves no Gradle cache to fall back on. Google's mirror of Maven
// Central serves the same files, and gradle/verification-metadata.xml still
// checks every one. The Android jobs copy this into ~/.gradle/init.d.
val mirror = uri("https://maven-central.storage-download.googleapis.com/maven2/")

fun RepositoryHandler.useMirror() = withType<MavenArtifactRepository>().configureEach {
    if (url.host == "repo.maven.apache.org") url = mirror
}

beforeSettings {
    pluginManagement.repositories.useMirror()
    dependencyResolutionManagement.repositories.useMirror()
}

// The plugin portal redirects Maven Central's modules to Maven Central itself,
// so the mirror goes ahead of it.
settingsEvaluated {
    val repos = pluginManagement.repositories
    if (repos.isEmpty()) repos.gradlePluginPortal()
    val first = repos.maven { url = mirror }
    repos.remove(first)
    repos.addFirst(first)
}

beforeProject {
    repositories.useMirror()
    buildscript.repositories.useMirror()
}
