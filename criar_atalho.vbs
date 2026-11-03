Set WshShell = CreateObject("WScript.Shell")
strDesktop = WshShell.SpecialFolders("Desktop")
Set oShellLink = WshShell.CreateShortcut(strDesktop & "\Painel Shopee Automation.lnk")
oShellLink.TargetPath = "C:\Users\thalgy lino\Desktop\INICIAR_PAINEL_LOCAL.bat"
oShellLink.WindowStyle = 1
oShellLink.Description = "Iniciar Painel Local Shopee"
oShellLink.WorkingDirectory = "C:\Users\thalgy lino\.gemini\antigravity-ide\scratch\shopee-automation"
oShellLink.Save
