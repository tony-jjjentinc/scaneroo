"""Run on the PC with the scanner:  py diag.py   -> paste the output back."""
import win32com.client

dm = win32com.client.Dispatch("WIA.DeviceManager")
print("WIA devices:", dm.DeviceInfos.Count)
for i in dm.DeviceInfos:
    print("\nDEVICE type=%s id=%s name=%s" % (i.Type, i.DeviceID, i.Properties("Name").Value))
    if i.Type != 1:
        continue
    dev = i.Connect()
    print("-- device properties")
    for p in dev.Properties:
        print(" ", p.PropertyID, p.Name, "=", repr(p.Value), "(read-only)" if p.IsReadOnly else "")
    item = dev.Items[1]
    print("-- item properties")
    for p in item.Properties:
        print(" ", p.PropertyID, p.Name, "=", repr(p.Value), "(read-only)" if p.IsReadOnly else "")
