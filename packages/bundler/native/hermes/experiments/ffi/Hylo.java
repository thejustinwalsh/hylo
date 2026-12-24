public class Hylo {
  static native int run();
  public static void main(String[] arguments) {
    System.load(arguments[0]);
    System.out.println("returned " + run() + " to Java");
  }
}
