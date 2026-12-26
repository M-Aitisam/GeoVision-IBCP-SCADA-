import 'package:dio/dio.dart';

import '../models/alert.dart';
import '../models/district.dart';
import '../models/report.dart';
import 'dio_client.dart';

class OfficerApi {
  /// The districts assigned to the officer.
  static Future<List<District>> me() async {
    final json = await DioClient.get('/officer/me');
    return [for (final d in json['districts'] as List) District.fromJson(d as Map<String, dynamic>)];
  }

  static Future<List<DistrictOverview>> overview() async {
    final json = await DioClient.get('/officer/overview');
    return [for (final d in json['districts'] as List) DistrictOverview.fromJson(d as Map<String, dynamic>)];
  }

  static Future<List<Report>> reports() async {
    final json = await DioClient.get('/officer/reports', query: {'limit': 500});
    return [for (final r in json['reports'] as List) Report.fromJson(r as Map<String, dynamic>)];
  }

  /// Returns the new report's id.
  static Future<String> createReport(NewReport report) async {
    final json = await DioClient.post('/officer/reports', data: report.toJson());
    return (json['report'] as Map)['report_id'] as String;
  }

  static Future<void> uploadPhoto(String reportId, String path) async {
    final form = FormData.fromMap({'file': await MultipartFile.fromFile(path, filename: 'photo.jpg')});
    await DioClient.post('/officer/reports/${Uri.encodeComponent(reportId)}/photos', data: form);
  }

  static Future<List<Alert>> alerts() async {
    final json = await DioClient.get('/officer/alerts', query: {'state': 'open'});
    return [for (final a in json['alerts'] as List) Alert.fromJson(a as Map<String, dynamic>)];
  }

  static Future<void> markAlertRead(String alertId) =>
      DioClient.post('/officer/alerts/${Uri.encodeComponent(alertId)}/read');

  static Future<void> markAllAlertsRead() => DioClient.post('/officer/alerts/read-all');
}
