# Окружение для сборки Android: Java 21 и Android SDK лежат в C:\ugaday-android.
# Все служебные папки — по латинскому пути: инструменты Android ломаются на кириллице
# (имя пользователя «Кирилл», папка «Угадай героя»).
# Использование:  . .\tools\android-env.ps1
$A = 'C:\ugaday-android'
$env:JAVA_HOME = "$A\jdk"
$env:ANDROID_HOME = "$A\sdk"
$env:ANDROID_SDK_ROOT = "$A\sdk"
$env:ANDROID_USER_HOME = "$A\android-home"
$env:GRADLE_USER_HOME = "$A\gradle"
$env:TEMP = "$A\tmp"
$env:TMP = "$A\tmp"
$env:JAVA_TOOL_OPTIONS = "-Djava.io.tmpdir=$A\tmp -Djdk.net.unixdomain.tmpdir=$A\tmp -Duser.home=$A\android-home"
$env:Path = "$A\jdk\bin;$A\sdk\platform-tools;$A\sdk\cmdline-tools\latest\bin;" + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
