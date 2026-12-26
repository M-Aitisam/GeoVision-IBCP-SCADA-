import 'package:material_ui/material_ui.dart';

import 'api/auth_api.dart';
import 'api/dio_client.dart';
import 'screens/alerts_screen.dart';
import 'screens/dashboard_screen.dart';
import 'screens/login_screen.dart';
import 'screens/my_reports_screen.dart';
import 'screens/new_report_screen.dart';
import 'screens/profile_screen.dart';
import 'storage/secure_storage.dart';
import 'widgets/loading.dart';

void main() => runApp(const FieldOfficerApp());

class FieldOfficerApp extends StatefulWidget {
  const FieldOfficerApp({super.key});

  @override
  State<FieldOfficerApp> createState() => _FieldOfficerAppState();
}

class _FieldOfficerAppState extends State<FieldOfficerApp> {
  final _navigator = GlobalKey<NavigatorState>();

  /// Null while the stored token is being checked.
  bool? _signedIn;

  @override
  void initState() {
    super.initState();
    DioClient.onUnauthorized = () => _show(signedIn: false);
    _checkToken();
  }

  Future<void> _checkToken() async {
    if (await SecureStorage.readToken() == null) return _show(signedIn: false);
    try {
      await AuthApi.me();
      _show(signedIn: true);
    } on ApiException catch (e) {
      // Without a connection the token may still be good: the dashboard then
      // says "No internet connection" and can be tried again.
      if (e.status != 401) _show(signedIn: true);
    }
  }

  void _show({required bool signedIn}) {
    if (!mounted) return;
    _navigator.currentState?.popUntil((route) => route.isFirst); // open dialogs and forms
    setState(() => _signedIn = signedIn);
  }

  ThemeData _theme(Brightness brightness) =>
      ThemeData(useMaterial3: true, colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF1E8549), brightness: brightness));

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'GeoVision Field Officer',
        debugShowCheckedModeBanner: false,
        navigatorKey: _navigator,
        theme: _theme(Brightness.light),
        darkTheme: _theme(Brightness.dark),
        home: switch (_signedIn) {
          null => const Scaffold(body: Loading()),
          false => LoginScreen(onLoggedIn: () => _show(signedIn: true)),
          true => HomeTabs(onLoggedOut: () => _show(signedIn: false)),
        },
      );
}

/// The four tabs of the bottom bar. A tab loads its data each time it is opened.
class HomeTabs extends StatefulWidget {
  const HomeTabs({super.key, required this.onLoggedOut});

  final VoidCallback onLoggedOut;

  @override
  State<HomeTabs> createState() => _HomeTabsState();
}

class _HomeTabsState extends State<HomeTabs> {
  static const _titles = ['Dashboard', 'My Reports', 'Alerts', 'Profile'];
  int _tab = 0;
  int _reportsVersion = 0;

  void _open(int tab) => setState(() => _tab = tab);

  Future<void> _newReport() async {
    final sent = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => const NewReportScreen()));
    if (sent == true && mounted) {
      setState(() {
        _tab = 1;
        _reportsVersion++; // loads the list again if it was already open
      });
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(_titles[_tab])),
        body: switch (_tab) {
          0 => DashboardScreen(onNewReport: _newReport, onOpenTab: _open),
          1 => MyReportsScreen(key: ValueKey(_reportsVersion)),
          2 => const AlertsScreen(),
          _ => ProfileScreen(onLoggedOut: widget.onLoggedOut),
        },
        floatingActionButton: _tab == 1
            ? FloatingActionButton.extended(onPressed: _newReport, icon: const Icon(Icons.add), label: const Text('New Report'))
            : null,
        bottomNavigationBar: NavigationBar(
          selectedIndex: _tab,
          onDestinationSelected: _open,
          destinations: const [
            NavigationDestination(icon: Icon(Icons.dashboard_outlined), selectedIcon: Icon(Icons.dashboard), label: 'Dashboard'),
            NavigationDestination(icon: Icon(Icons.assignment_outlined), selectedIcon: Icon(Icons.assignment), label: 'Reports'),
            NavigationDestination(icon: Icon(Icons.notifications_outlined), selectedIcon: Icon(Icons.notifications), label: 'Alerts'),
            NavigationDestination(icon: Icon(Icons.person_outline), selectedIcon: Icon(Icons.person), label: 'Profile'),
          ],
        ),
      );
}
