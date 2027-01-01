' Keeps the Colab helper running with no window, from Windows sign-in onwards.
' Started by "Lyrics Video Colab helper.vbs" in the Startup folder. Delete that file to turn it off.
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
here = files.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = files.GetAbsolutePathName(files.BuildPath(here, "..\..\.."))
Do
  shell.Run "cmd /c node --no-warnings --env-file=apps\frontend\.env.local apps\renderer\colab\helper.mjs >> ""%TEMP%\lyrics-colab-helper.log"" 2>&1", 0, True
  WScript.Sleep 60000
Loop
