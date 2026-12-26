import sys,subprocess; f=sys.argv[1]; print(subprocess.run(['node','proto.cjs',f,f,'60'],check=True,capture_output=True,text=True).stdout)
